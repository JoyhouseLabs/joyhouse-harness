import { randomBytes } from 'node:crypto'
import { hash, HttpError, identifier } from './store.mjs'
import { SESSION_AGE } from './web-store.mjs'

export class IdentityStore {
  constructor(store) {
    this.store=store;this.db=store.db
    this.db.exec(`CREATE TABLE IF NOT EXISTS library_identities (id TEXT PRIMARY KEY,issuer TEXT NOT NULL,subject TEXT NOT NULL,name TEXT NOT NULL,UNIQUE(issuer,subject));
      CREATE TABLE IF NOT EXISTS library_owners (vault TEXT PRIMARY KEY REFERENCES vaults(id),identity TEXT NOT NULL REFERENCES library_identities(id));
      CREATE TABLE IF NOT EXISTS library_web_actors (vault TEXT PRIMARY KEY REFERENCES vaults(id),device TEXT NOT NULL REFERENCES devices(hash));
      CREATE TABLE IF NOT EXISTS library_account_sessions (hash TEXT PRIMARY KEY,identity TEXT NOT NULL REFERENCES library_identities(id),vault TEXT,csrf TEXT NOT NULL,expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS library_oauth_attempts (state TEXT PRIMARY KEY,browser TEXT NOT NULL,verifier TEXT NOT NULL,expires INTEGER NOT NULL);`)
  }
  attempt(now=Date.now()) {
    this.db.prepare('DELETE FROM library_oauth_attempts WHERE expires<=?').run(now)
    if(this.db.prepare('SELECT count(*) AS n FROM library_oauth_attempts').get().n>=10000)throw new HttpError(429,'WEB_RATE_LIMITED')
    const state=randomBytes(32).toString('hex'),browser=randomBytes(32).toString('hex'),verifier=randomBytes(32).toString('base64url')
    this.db.prepare('INSERT INTO library_oauth_attempts VALUES (?,?,?,?)').run(hash(state),hash(browser),verifier,now+600000)
    return {state,browser,verifier}
  }
  consume(state,browser,now=Date.now()) {
    if(!/^[a-f0-9]{64}$/.test(state??'')||!/^[a-f0-9]{64}$/.test(browser??''))throw new HttpError(400,'WEB_OAUTH_STATE')
    const row=this.db.prepare('DELETE FROM library_oauth_attempts WHERE state=? AND browser=? AND expires>? RETURNING verifier').get(hash(state),hash(browser),now)
    if(!row)throw new HttpError(400,'WEB_OAUTH_STATE')
    return row.verifier
  }
  issue(issuer,account,now=Date.now()) {
    if(!account||typeof account.user_id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(account.user_id)||account.status!=='active')throw new HttpError(403,'WEB_OAUTH_ACCOUNT')
    const identity=hash(issuer+'\0'+account.user_id),name=typeof account.display_name==='string'?account.display_name.replace(/[\x00-\x1f\x7f]/g,'').trim().slice(0,60):'Joyhouse 用户'
    this.db.prepare('INSERT INTO library_identities VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name').run(identity,issuer,account.user_id,name||'Joyhouse 用户')
    const vault=this.db.prepare('SELECT vault FROM library_owners WHERE identity=? ORDER BY vault LIMIT 1').get(identity)?.vault??null
    this.db.prepare('DELETE FROM library_account_sessions WHERE expires<=?').run(now)
    this.db.prepare('DELETE FROM library_account_sessions WHERE identity=? AND hash IN (SELECT hash FROM library_account_sessions WHERE identity=? ORDER BY expires DESC LIMIT -1 OFFSET 19)').run(identity,identity)
    const session=randomBytes(32).toString('hex'),csrf=randomBytes(32).toString('hex')
    this.db.prepare('INSERT INTO library_account_sessions VALUES (?,?,?,?,?)').run(hash(session),identity,vault,csrf,now+SESSION_AGE)
    return {session,...this.authorize(session,now)}
  }
  authorize(token,now=Date.now()) {
    if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))return null
    const row=this.db.prepare(`SELECT s.hash AS sessionHash,s.identity,s.vault,s.csrf,s.expires,i.name AS account
      FROM library_account_sessions s JOIN library_identities i ON i.id=s.identity WHERE s.hash=? AND s.expires>?`).get(hash(token),now)
    if(!row)return null
    row.mode='wechat'
    if(row.vault){
      const owned=this.db.prepare(`SELECT d.hash FROM library_owners o JOIN library_web_actors a ON a.vault=o.vault JOIN devices d ON d.hash=a.device
        WHERE o.identity=? AND o.vault=? AND d.revoked=0`).get(row.identity,row.vault)
      if(!owned)throw new HttpError(403,'WEB_LIBRARY_ACCESS')
      row.hash=owned.hash
    }
    return row
  }
  libraries(auth){return this.db.prepare('SELECT vault FROM library_owners WHERE identity=? ORDER BY vault').all(auth.identity)}
  requireIdentity(auth){if(auth.mode!=='wechat')throw new HttpError(403,'WEB_WECHAT_REQUIRED')}
  actor(vault){
    if(this.db.prepare('SELECT device FROM library_web_actors WHERE vault=?').get(vault))return
    const token=randomBytes(32).toString('hex')
    this.db.prepare('INSERT INTO devices(hash,vault,label) VALUES (?,?,?)').run(hash(token),vault,'微信网页')
    this.db.prepare('INSERT INTO library_web_actors VALUES (?,?)').run(vault,hash(token))
  }
  bind(auth,vault,token) {
    this.requireIdentity(auth)
    if(!identifier(vault)||typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))throw new HttpError(401,'WEB_UNAUTHORIZED')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.store.authorize(token,vault)
      const owner=this.db.prepare('SELECT identity FROM library_owners WHERE vault=?').get(vault)
      if(owner&&owner.identity!==auth.identity)throw new HttpError(409,'WEB_LIBRARY_ALREADY_BOUND')
      this.db.prepare('INSERT OR IGNORE INTO library_owners VALUES (?,?)').run(vault,auth.identity)
      this.actor(vault)
      this.db.prepare('UPDATE library_account_sessions SET vault=? WHERE hash=?').run(vault,auth.sessionHash)
      this.db.exec('COMMIT')
    }catch(error){this.db.exec('ROLLBACK');throw error}
    return {vault}
  }
  create(auth){
    this.requireIdentity(auth)
    this.db.exec('BEGIN IMMEDIATE')
    try{
      if(this.libraries(auth).length>=20)throw new HttpError(409,'WEB_LIBRARY_LIMIT')
      const vault='library-'+randomBytes(12).toString('hex')
      this.db.prepare('INSERT INTO vaults VALUES (?,?)').run(vault,'wx-'+auth.identity.slice(0,32))
      this.db.prepare('INSERT INTO library_owners VALUES (?,?)').run(vault,auth.identity)
      this.actor(vault)
      this.db.prepare('UPDATE library_account_sessions SET vault=? WHERE hash=?').run(vault,auth.sessionHash)
      this.db.exec('COMMIT');return {vault}
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  select(auth,vault){
    this.requireIdentity(auth)
    if(!this.db.prepare('SELECT 1 FROM library_owners WHERE identity=? AND vault=?').get(auth.identity,vault))throw new HttpError(403,'WEB_LIBRARY_ACCESS')
    this.db.prepare('UPDATE library_account_sessions SET vault=? WHERE hash=?').run(vault,auth.sessionHash)
  }
  device(auth,label,endpoint){
    this.requireIdentity(auth)
    if(!auth.vault||typeof label!=='string'||!label.trim()||label.length>100)throw new HttpError(400,'WEB_INVALID_DEVICE')
    if(this.devices(auth).length>=100)throw new HttpError(409,'WEB_DEVICE_LIMIT')
    const account=this.db.prepare('SELECT account FROM vaults WHERE id=?').get(auth.vault).account
    const token=this.store.provision(account,auth.vault,label.trim())
    return {protocol:1,endpoint,vault:auth.vault,account,token}
  }
  devices(auth){
    this.requireIdentity(auth)
    if(!auth.vault)throw new HttpError(409,'WEB_LIBRARY_REQUIRED')
    return this.db.prepare(`SELECT hash AS id,label FROM devices WHERE vault=? AND revoked=0 AND hash NOT IN (SELECT device FROM library_web_actors) ORDER BY rowid DESC`).all(auth.vault)
  }
  revokeDevice(auth,id){
    this.requireIdentity(auth)
    if(typeof id!=='string'||!this.devices(auth).some(device=>device.id===id))throw new HttpError(404,'WEB_DEVICE_NOT_FOUND')
    this.db.prepare('UPDATE devices SET revoked=1 WHERE vault=? AND hash=?').run(auth.vault,id)
  }
  logout(token){this.db.prepare('DELETE FROM library_account_sessions WHERE hash=?').run(hash(token))}
}

export function oauthConfig(origin, options={}){
  const issuer=options.authOrigin??process.env.JOYHOUSE_LIBRARY_AUTH_ORIGIN
  const clientId=options.clientId??process.env.JOYHOUSE_LIBRARY_OAUTH_CLIENT_ID
  if(!issuer||!clientId)return null
  const url=new URL(issuer)
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/'||!identifier(clientId))throw new Error('INVALID_OAUTH_CONFIGURATION')
  return {issuer:url.origin,clientId,redirectUri:origin+'/auth/callback'}
}
export async function exchangeCode(config,code,verifier){
  let response
  try{response=await fetch(config.issuer+'/oauth/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({grant_type:'authorization_code',client_id:config.clientId,redirect_uri:config.redirectUri,code,code_verifier:verifier})})}catch{throw new HttpError(502,'WEB_OAUTH_UNAVAILABLE')}
  if(!response.ok)throw new HttpError(502,'WEB_OAUTH_EXCHANGE')
  let size=0;const chunks=[]
  for await(const chunk of response.body){size+=chunk.length;if(size>65536)throw new HttpError(502,'WEB_OAUTH_EXCHANGE');chunks.push(chunk)}
  try{return JSON.parse(Buffer.concat(chunks).toString()).account}catch{throw new HttpError(502,'WEB_OAUTH_EXCHANGE')}
}
