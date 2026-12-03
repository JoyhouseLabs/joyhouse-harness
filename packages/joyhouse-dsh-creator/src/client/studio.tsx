import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { StudioState, ModelOption, RequestData, Job, Format } from '../contracts.ts';
import type { ClientApi } from './api.ts';
import { zh, type Key, type Translate } from './locales.ts';
import { CSS } from './styles.ts';
import { ProfileForm, ReferenceForm, TopicForm, GenerationPanel, JobCard, ProjectEditor, Source } from './panels.tsx';
type View = 'overview' | 'references' | 'topics' | 'projects' | 'jobs' | 'profile';
export function Studio({ api, t, close, controls }: {
    api: ClientApi;
    t: Translate;
    close: () => void;
    controls: ReactNode;
}): React.JSX.Element {
    const lock = useRef(false), alive = useRef(true), readSeq = useRef(0);
    const [state, setState] = useState<StudioState | null>(null), [models, setModels] = useState<ModelOption[]>([]), [identityId, setIdentity] = useState(''), [view, setView] = useState<View>('overview'), [creating, setCreating] = useState(false), [projectId, setProject] = useState(''), [selected, setSelected] = useState<string[]>([]), [format, setFormat] = useState<Format>('xiaohongshu'), [busy, setBusy] = useState(false), [dirty, setDirty] = useState(false), [editorEpoch, setEditorEpoch] = useState(0), [message, setMessage] = useState(''), [error, setError] = useState(false);
    const current = useRef(state);
    current.current = state;
    const identity = state?.identities.find(i => i.id === identityId) ?? null, project = state?.projects.find(p => p.id === projectId && p.identityId === identityId) ?? null;
    const references = state?.references.filter(r => r.identityId === identityId) ?? [], topics = state?.topics.filter(r => r.identityId === identityId) ?? [], projects = state?.projects.filter(r => r.identityId === identityId) ?? [], jobs = state?.jobs.filter(r => r.identityId === identityId) ?? [];
    const running = state?.jobs.some(j => j.status === 'running') ?? false;
    function tell(text: string, isError = false): void { setMessage(text); setError(isError); }
    function explain(e: unknown): string { const code = e instanceof Error ? e.message : ''; return Object.hasOwn(zh, code) ? t(code as Key) : t('networkError'); }
    async function reload(): Promise<void> { const seq = ++readSeq.current; const next = await api<StudioState>('state'); if (alive.current && seq === readSeq.current) {
        current.current = next;
        setState(next);
        setSelected(ids => ids.filter(id => next.references.some(r => r.id === id)));
    } }
    async function loadModels(): Promise<void> { try {
        const next = await api<ModelOption[]>('models');
        if (alive.current)
            setModels(next);
    }
    catch (e) {
        if (alive.current)
            tell(explain(e), true);
    } }
    function leave(action: () => void): void { if (lock.current) {
        tell(t('busy'));
        return;
    } if (dirty && !confirm(t('unsaved')))
        return; setDirty(false); setMessage(''); action(); }
    useEffect(() => { alive.current = true; void reload().catch(e => tell(explain(e), true)); void loadModels(); return () => { alive.current = false; readSeq.current++; }; }, []);
    useEffect(() => { if (!running)
        return; let stopped = false; const timer = setInterval(() => { if (!lock.current && !stopped)
        void reload().catch(e => { if (!stopped)
            tell(explain(e), true); }); }, 1500); return () => { stopped = true; clearInterval(timer); }; }, [running]);
    async function mutate(method: string, data: RequestData): Promise<{
        id: string;
    } | null> {
        if (lock.current || !current.current)
            return null;
        lock.current = true;
        setBusy(true);
        try {
            const r = await api<{
                id: string;
            }>(method, { ...data, version: current.current.version, operationId: crypto.randomUUID() });
            await reload();
            tell(t('saved'));
            return r;
        }
        catch (e) {
            try {
                await reload();
            }
            catch { /* 保留已加载的内容供用户重试。 */ }
            tell(explain(e), true);
            return null;
        }
        finally {
            lock.current = false;
            if (alive.current)
                setBusy(false);
        }
    }
    function navigate(next: View): void { leave(() => { setView(next); setProject(''); }); }
    function selectIdentity(id: string): void { leave(() => { setIdentity(id); setView('overview'); setProject(''); setSelected([]); setCreating(false); }); }
    async function download(): Promise<void> { if (!project)
        return; try {
        const result = await api<{
            name: string;
            markdown: string;
        }>('export', { id: project.id, identityId });
        const url = URL.createObjectURL(new Blob([result.markdown], { type: 'text/markdown;charset=utf-8' })), link = document.createElement('a');
        link.href = url;
        link.download = (result.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').slice(0, 80) || 'draft') + '.md';
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        tell(t('downloaded'));
    }
    catch (e) {
        tell(explain(e), true);
    } }
    function adopt(job: Job): void { if (dirty && !confirm(t('unsaved')))
        return; if (!confirm(t(job.kind === 'style' ? 'styleConfirm' : 'draftConfirm')))
        return; void mutate('job.adopt', { identityId, id: job.id }).then(r => { if (r) {
        setDirty(false);
        setEditorEpoch(n => n + 1);
    } }); }
    function renderJob(job: Job): React.JSX.Element { return <JobCard key={job.id} job={job} t={t} busy={busy} onAdopt={() => adopt(job)} onCancel={() => void mutate('job.cancel', { identityId, id: job.id })}/>; }
    function generator(kind: 'style' | 'topics' | 'draft'): React.JSX.Element { return <GenerationPanel key={`${identityId}-${projectId}-${kind}-${selected.join(',')}`} t={t} kind={kind} identityId={identityId} project={project} referenceIds={selected} models={models} busy={busy} running={running} mutate={mutate} reload={() => void loadModels()} started={() => { tell(t('generating')); }}/>; }
    return <section className="creator" aria-labelledby="creator-title"><style>{CSS}</style>
 <header><div><h1 id="creator-title">{t('title')}</h1><small>{identity?.name ?? t('subtitle')} · {t(dirty ? 'dirty' : 'local')}</small></div><div className="actions">{controls}<button disabled={busy} onClick={() => void reload().then(() => loadModels()).catch(e => tell(explain(e), true))}>{t('refresh')}</button><button type="button" className="close" title={t('close')} aria-label={t('close')} onClick={close}>×</button></div></header>
 <div className="body">{identity && !creating && <nav aria-label={t('title')}><button onClick={() => selectIdentity('')}>← {t('back')}</button>{(['overview', 'references', 'topics', 'projects', 'jobs', 'profile'] as const).map(v => <button key={v} aria-current={view === v} onClick={() => navigate(v)}>{t(v)}</button>)}<p className="nav-foot">{t('privacy')}</p></nav>}
 <main>{message && <div role="status" className={'notice' + (error ? ' error' : '')}>{message}</div>}{!state ? <div className="empty"><p>{t('loading')}</p><button onClick={() => void reload().catch(e => tell(explain(e), true))}>{t('retry')}</button></div> : creating || view === 'profile' ? <ProfileForm api={api} models={models} refreshModels={() => void loadModels()} key={creating ? 'new' : identityId} identity={creating ? null : identity} t={t} busy={busy} mutate={mutate} dirty={() => setDirty(true)} done={id => { setDirty(false); setIdentity(id); setCreating(false); setView('overview'); }} cancel={() => leave(() => { setCreating(false); setView('overview'); })}/> : !identity ? <>
 <div className="top"><h2>{t('back')}</h2><button className="primary" onClick={() => leave(() => setCreating(true))}>{t('newIdentity')}</button></div>{!state.identities.length ? <div className="empty"><h2>{t('empty')}</h2><p>{t('emptyHelp')}</p><button className="primary" onClick={() => setCreating(true)}>{t('newIdentity')}</button></div> : <div className="cards">{state.identities.map(i => <section key={i.id} className="card"><h3>{i.name}</h3><span className="tag">{i.platform}</span><p>{i.positioning || t('subtitle')}</p><small>{state.projects.filter(p => p.identityId === i.id).length} {t('projectCount')}</small><div className="actions"><button onClick={() => selectIdentity(i.id)}>{t('open')}</button></div></section>)}</div>}<p className="muted">{t('privacy')}</p>
 </> : view === 'overview' ? <><div className="top"><h2>{identity.name}</h2><button onClick={() => navigate('profile')}>{t('editProfile')}</button></div><p>{identity.positioning}</p><div className="cards">{(['references', 'topics', 'projects'] as const).map((v, n) => <section className="card" key={v}><h3>{t(v)}</h3><p>{[references.length, topics.length, projects.length][n]}</p><button onClick={() => navigate(v)}>{t('open')}</button></section>)}</div><p className="muted">{t('candidateNote')}</p>{jobs.filter(j => j.status === 'running').map(renderJob)}</> : view === 'references' ? <><h2>{t('references')}</h2><p className="muted">{t('selectedSourcesHelp')}</p><div className="cols"><div>{!references.length && <p className="muted">{t('noReferences')}</p>}{references.map(r => <section className="card" key={r.id}><div className="source-head"><label><input type="checkbox" checked={selected.includes(r.id)} disabled={!selected.includes(r.id) && selected.length >= 10} onChange={e => setSelected(old => e.target.checked ? [...old, r.id] : old.filter(id => id !== r.id))}/><strong>{r.title}</strong></label><button disabled={busy} onClick={() => { if (confirm(t('deleteConfirm')))
            void mutate('reference.remove', { identityId, id: r.id }); }}>{t('remove')}</button></div><Source reference={r} t={t}/></section>)}<ReferenceForm t={t} identityId={identityId} busy={busy} mutate={mutate} dirty={() => setDirty(true)} clean={() => setDirty(false)} onError={m => tell(m, true)}/></div><div>{generator('style')}{jobs.filter(j => j.kind === 'style').slice(-3).reverse().map(renderJob)}</div></div></> : view === 'topics' ? <><h2>{t('topics')}</h2><div className="cols"><div><TopicForm t={t} identityId={identityId} busy={busy} mutate={mutate} dirty={() => setDirty(true)} clean={() => setDirty(false)}/><label className="field">{t('format')}<select value={format} onChange={e => setFormat(e.target.value as Format)}><option value="xiaohongshu">{t('xiaohongshu')}</option><option value="article">{t('article')}</option><option value="video-script">{t('videoScript')}</option></select></label>{!topics.length && <p className="muted">{t('noTopics')}</p>}{topics.map(topic => <section className="card" key={topic.id}><h3>{topic.title}</h3><p>{topic.brief}</p><button disabled={busy} onClick={() => leave(() => { void mutate('project.create', { identityId, topicId: topic.id, format, referenceIds: selected }).then(r => { if (r) {
            setProject(r.id);
            setView('projects');
        } }); })}>{t('newProject')}</button></section>)}</div><div>{generator('topics')}{jobs.filter(j => j.kind === 'topics').slice(-3).reverse().map(renderJob)}</div></div></> : view === 'projects' ? project ? <><button onClick={() => leave(() => setProject(''))}>← {t('returnProjects')}</button><div className="cols"><ProjectEditor key={`${project.id}-${editorEpoch}`} project={project} t={t} busy={busy} mutate={mutate} dirty={() => setDirty(true)} clean={() => { setDirty(false); setEditorEpoch(n => n + 1); }} onExport={() => void download()}/><div>{generator('draft')}{jobs.filter(j => j.projectId === project.id).slice(-3).reverse().map(renderJob)}</div></div></> : <><h2>{t('projects')}</h2>{!projects.length ? <div className="empty"><p>{t('noProjects')}</p><button onClick={() => navigate('topics')}>{t('topics')}</button></div> : <div className="cards">{projects.map(p => <section className="card" key={p.id}><h3>{p.title}</h3><p>{t(p.format === 'video-script' ? 'videoScript' : p.format)}</p><small>{t('snapshot')} v{p.profile.revision} · {p.revisions.length} {t('revision')}</small><div className="actions"><button onClick={() => leave(() => setProject(p.id))}>{t('open')}</button></div></section>)}</div>}</> : <><h2>{t('jobs')}</h2><p className="muted">{t('candidateNote')}</p>{!jobs.length && <p>{t('none')}</p>}{[...jobs].reverse().map(renderJob)}</>}
 </main></div></section>;
}
