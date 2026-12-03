import { useEffect, useRef, useState } from 'react';
import type { Profile, ModelOption } from '../contracts.ts';
import { PROFILE_FIELDS } from '../profile-assist.ts';
import type { ProfileField, ProfileSuggestion } from '../profile-assist.ts';
import type { ClientApi } from './api.ts';
import { zh } from './locales.ts';
import type { Translate, Key } from './locales.ts';

interface Props {
    value: Profile;
    t: Translate;
    api: ClientApi;
    models: ModelOption[];
    busy: boolean;
    refreshModels: () => void;
    update: (field: ProfileField, value: string) => void;
    dirty: () => void;
}

export function ProfileAssistant({ value, t, api, models, busy, refreshModels, update, dirty }: Props): React.JSX.Element {
    const [selection, setSelection] = useState('');
    const [target, setTarget] = useState<ProfileField | 'all'>('all');
    const [brief, setBrief] = useState('');
    const [consent, setConsent] = useState(false);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    const [result, setResult] = useState<{ candidate: ProfileSuggestion; snapshot: Profile } | null>(null);
    const [applied, setApplied] = useState<ProfileField[]>([]);
    const active = useRef<AbortController | null>(null);
    const model = models.find(m => JSON.stringify([m.provider, m.model]) === selection);

    useEffect(() => () => { active.current?.abort(); active.current = null; }, []);

    async function generate(): Promise<void> {
        if (!model || !consent || active.current || busy) return;
        const controller = new AbortController();
        active.current = controller;
        const snapshot = { ...value };
        setPending(true); setError('');
        try {
            const candidate = await api<ProfileSuggestion>('profile.suggest', {
                draft: snapshot, fields: target === 'all' ? [...PROFILE_FIELDS] : [target],
                brief, provider: model.provider, model: model.model, consent: true,
            }, controller.signal);
            if (active.current !== controller || controller.signal.aborted) return;
            setResult({ candidate, snapshot }); setApplied([]);
        } catch (e) {
            if (active.current !== controller) return;
            const code = e instanceof Error ? e.message : '';
            setError(controller.signal.aborted ? t('CANCELLED') : Object.hasOwn(zh, code) ? t(code as Key) : t('networkError'));
        } finally {
            if (active.current === controller) {
                active.current = null; setPending(false); setConsent(false);
            }
        }
    }

    function adopt(field: ProfileField): void {
        const suggestion = result?.candidate.suggestions[field];
        if (!suggestion || busy || pending) return;
        if (value[field] !== result?.snapshot[field] && !confirm(t('assistChanged'))) return;
        update(field, suggestion);
        setApplied(previous => [...previous, field]);
    }

    return <details className="card">
        <summary style={{fontWeight:600,color:'var(--ink)'}}>{t('assistTitle')}</summary>
        <p className="muted">{t('assistHelp')}</p>
        <label className="field">{t('assistTarget')}
            <select disabled={busy || pending} value={target} onChange={e => { setTarget(e.target.value as ProfileField | 'all'); setConsent(false); }}>
                <option value="all">{t('assistAll')}</option>
                {PROFILE_FIELDS.map(field => <option key={field} value={field}>{t(field)}</option>)}
            </select>
        </label>
        <label className="field">{t('assistBrief')}
            <textarea disabled={busy || pending} maxLength={5000} value={brief} placeholder={t('assistExample')}
                onChange={e => { setBrief(e.target.value); setConsent(false); dirty(); }}/>
        </label>
        <label className="field">{t('model')}
            <select disabled={busy || pending} value={selection} onChange={e => { setSelection(e.target.value); setConsent(false); }}>
                <option value="">{t('model')}</option>
                {models.map(m => <option key={JSON.stringify([m.provider, m.model])} value={JSON.stringify([m.provider, m.model])}>{m.providerName} / {m.name}</option>)}
            </select>
        </label>
        {!models.length && <p className="muted">{t('noModel')} <button type="button" disabled={pending} onClick={refreshModels}>{t('refresh')}</button></p>}
        <label className="check"><input type="checkbox" disabled={busy || pending} checked={consent} onChange={e => setConsent(e.target.checked)}/><span>{t('assistConsent')}</span></label>
        <div className="actions">
            <button type="button" className="primary" disabled={busy || pending || !model || !consent} onClick={() => void generate()}>{t(pending ? 'generating' : 'assistGenerate')}</button>
            {pending && <button type="button" onClick={() => active.current?.abort()}>{t('cancelJob')}</button>}
        </div>
        {error && <p role="alert" className="error">{error}</p>}
        {pending && <p role="status">{t('assistPending')}</p>}
        {result && <div aria-live="polite">
            <p className="muted">{t('assistReview')}</p>
            {!!result.candidate.questions.length && <section><h3>{t('assistQuestions')}</h3><ul>{result.candidate.questions.map((question, index) => <li key={index}>{question}</li>)}</ul></section>}
            {PROFILE_FIELDS.map(field => {
                const suggestion = result.candidate.suggestions[field];
                if (!suggestion) return null;
                return <section className="card" key={field}>
                    <h3>{t(field)}</h3>
                    <details><summary>{t('assistOriginal')}</summary><pre>{result.snapshot[field] || t('assistBlank')}</pre></details>
                    <pre>{suggestion}</pre>
                    <button type="button" disabled={busy || pending || applied.includes(field)} onClick={() => adopt(field)}>{t(applied.includes(field) ? 'assistApplied' : 'assistApply')}</button>
                </section>;
            })}
        </div>}
    </details>;
}
