import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { fail, object, text, ids, profile, sourceUrl } from './contracts.ts';
import type { StudioState, RequestData, Job, Project, Reference, Identity, Topic } from './contracts.ts';
import { prompt } from './prompts.ts';
const now = (): string => new Date().toISOString();
function byId<T extends {
    id: string;
}>(items: T[], id: unknown): T { const found = items.find(item => item.id === id); if (!found)
    fail('NOT_FOUND'); return found; }
function owned<T extends {
    id: string;
    identityId: string;
}>(items: T[], id: unknown, identityId: string): T { const row = byId(items, id); if (row.identityId !== identityId)
    fail('WRONG_IDENTITY'); return row; }
function selected(state: StudioState, identityId: string, input: unknown): Reference[] { return ids(input).map(id => owned(state.references, id, identityId)); }
const EMPTY: StudioState = { schema: 1, version: 0, identities: [], references: [], topics: [], projects: [], jobs: [] };
export class CreatorStore {
    readonly db: DatabaseSync;
    constructor(path: string) {
        if (path !== ':memory:')
            mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        this.db = new DatabaseSync(path);
        if (path !== ':memory:')
            chmodSync(path, 0o600);
        this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS studio (id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL); CREATE TABLE IF NOT EXISTS operations (id TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL);');
        this.db.prepare('INSERT OR IGNORE INTO studio VALUES (1,?)').run(JSON.stringify(EMPTY));
        if (this.read().schema !== 1)
            fail('SCHEMA_UNSUPPORTED');
    }
    read(): StudioState { return JSON.parse(this.db.prepare('SELECT document FROM studio WHERE id=1').get()!.document as string) as StudioState; }
    private save(state: StudioState): void { state.version++; const data = JSON.stringify(state); if (Buffer.byteLength(data) > 24 * 1024 * 1024)
        fail('LIMIT'); this.db.prepare('UPDATE studio SET document=? WHERE id=1').run(data); }
    interruptRunning(): void { this.db.exec('BEGIN IMMEDIATE'); try {
        const s = this.read();
        let changed = false;
        for (const j of s.jobs)
            if (j.status === 'running') {
                j.status = 'interrupted';
                j.error = 'INTERRUPTED';
                j.finished = now();
                changed = true;
            }
        if (changed)
            this.save(s);
        this.db.exec('COMMIT');
    }
    catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
    } }
    mutate(action: string, input: unknown): {
        id: string;
    } {
        const data = object(input), op = text(data.operationId, 80, true), digest = createHash('sha256').update(JSON.stringify({ action, data })).digest('hex');
        this.db.exec('BEGIN IMMEDIATE');
        try {
            const previous = this.db.prepare('SELECT digest,result FROM operations WHERE id=?').get(op);
            if (previous) {
                if (previous.digest !== digest)
                    fail('OPERATION_CONFLICT');
                this.db.exec('COMMIT');
                return JSON.parse(previous.result as string) as {
                    id: string;
                };
            }
            const state = this.read();
            if (data.version !== state.version)
                fail('CONFLICT');
            const result = this.change(state, action, data);
            this.save(state);
            this.db.prepare('INSERT INTO operations VALUES (?,?,?)').run(op, digest, JSON.stringify(result));
            this.db.exec('COMMIT');
            return result;
        }
        catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
    }
    private change(s: StudioState, action: string, d: RequestData): {
        id: string;
    } {
        if (action === 'identity.save') {
            const fields = profile(d.profile);
            if (d.id) {
                const i = byId(s.identities, d.id);
                if (d.baseRevision !== i.revision)
                    fail('STALE_PROFILE');
                Object.assign(i, fields, { revision: i.revision + 1 });
                return { id: i.id };
            }
            if (s.identities.length >= 50)
                fail('LIMIT');
            const i: Identity = { ...fields, id: randomUUID(), revision: 1, created: now() };
            s.identities.push(i);
            return { id: i.id };
        }
        const identity = byId(s.identities, d.identityId);
        if (action === 'reference.add') {
            if (s.references.filter(r => r.identityId === identity.id).length >= 200)
                fail('LIMIT');
            const ownership = d.ownership;
            if (ownership !== 'own' && ownership !== 'reference')
                fail('INVALID_INPUT');
            const r: Reference = { id: randomUUID(), identityId: identity.id, title: text(d.title, 200, true), content: text(d.content, 20000, true), url: sourceUrl(d.url), ownership, created: now() };
            s.references.push(r);
            return { id: r.id };
        }
        if (action === 'reference.remove') {
            const r = owned(s.references, d.id, identity.id);
            s.references = s.references.filter(item => item.id !== r.id);
            return { id: r.id };
        }
        if (action === 'topic.add') {
            if (s.topics.filter(t => t.identityId === identity.id).length >= 200)
                fail('LIMIT');
            const t: Topic = { id: randomUUID(), identityId: identity.id, title: text(d.title, 200, true), brief: text(d.brief, 5000), created: now() };
            s.topics.push(t);
            return { id: t.id };
        }
        if (action === 'project.create') {
            if (s.projects.filter(p => p.identityId === identity.id).length >= 100)
                fail('LIMIT');
            const format = d.format;
            if (!['xiaohongshu', 'article', 'video-script'].includes(format as string))
                fail('INVALID_INPUT');
            const topic = owned(s.topics, d.topicId, identity.id), references = selected(s, identity.id, d.referenceIds);
            const p: Project = { id: randomUUID(), identityId: identity.id, title: topic.title, format: format as Project['format'], profile: structuredClone(identity), topic: structuredClone(topic), references: structuredClone(references), revisions: [], created: now() };
            s.projects.push(p);
            return { id: p.id };
        }
        if (action === 'project.save') {
            const p = owned(s.projects, d.id, identity.id);
            if (d.baseRevision !== (p.revisions.at(-1)?.id ?? null))
                fail('DRAFT_CONFLICT');
            if (p.revisions.length >= 100)
                fail('LIMIT');
            const content = text(d.content, 60000, true);
            p.revisions.push({ id: randomUUID(), content, created: now(), origin: 'manual', jobId: null });
            return { id: p.id };
        }
        if (action === 'job.start') {
            if (s.jobs.some(j => j.status === 'running'))
                fail('BUSY');
            if (s.jobs.length >= 500)
                fail('LIMIT');
            const kind = d.kind;
            if (kind !== 'style' && kind !== 'topics' && kind !== 'draft')
                fail('INVALID_INPUT');
            const project = kind === 'draft' ? owned(s.projects, d.projectId, identity.id) : undefined;
            const references = project?.references ?? selected(s, identity.id, d.referenceIds);
            if (kind === 'style' && !references.length)
                fail('REFERENCES_REQUIRED');
            const effective = project?.profile ?? identity, brief = text(d.brief, 5000);
            const j: Job = { id: randomUUID(), identityId: identity.id, projectId: project?.id ?? null, kind, status: 'running', prompt: prompt(kind, effective, references, brief, project), result: '', error: '', provider: text(d.provider, 150, true), model: text(d.model, 200, true), referenceIds: references.map(r => r.id), profileRevision: effective.revision, adopted: false, created: now(), finished: null };
            if (j.prompt.length > 80000)
                fail('INPUT_LIMIT');
            s.jobs.push(j);
            return { id: j.id };
        }
        if (action === 'job.adopt') {
            const j = owned(s.jobs, d.id, identity.id);
            if (j.status !== 'completed' || j.adopted)
                fail('INVALID_JOB');
            if (j.kind === 'style') {
                if (identity.revision !== j.profileRevision)
                    fail('STALE_PROFILE');
                identity.style = j.result;
                identity.revision++;
            }
            else if (j.kind === 'draft') {
                const p = owned(s.projects, j.projectId, identity.id);
                if (p.revisions.length >= 100)
                    fail('LIMIT');
                p.revisions.push({ id: randomUUID(), content: j.result, origin: 'model', jobId: j.id, created: now() });
            }
            else
                fail('INVALID_JOB');
            j.adopted = true;
            return { id: j.id };
        }
        return fail('UNKNOWN_ACTION');
    }
    finish(id: string, status: Job['status'], result = '', error = ''): void {
        this.db.exec('BEGIN IMMEDIATE');
        try {
            const s = this.read(), job = byId(s.jobs, id);
            if (job.status === 'running') {
                job.status = status;
                job.result = result;
                job.error = error;
                job.finished = now();
                this.save(s);
            }
            this.db.exec('COMMIT');
        }
        catch (e) {
            this.db.exec('ROLLBACK');
            throw e;
        }
    }
    close(): void { this.db.close(); }
}
