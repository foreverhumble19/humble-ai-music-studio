const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

function response(data, status=200, headers={}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } });
}
function cors(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowedOrigins = new Set([
    "https://foreverhumble19.github.io",
    "https://nova-music-studio.pages.dev",
    ...(env.HUMBLE_SITE_ORIGIN || "").split(",").map(value => value.trim()).filter(Boolean)
  ]);
  if (origin && !allowedOrigins.has(origin)) return null;
  return {
    "access-control-allow-origin": origin || "https://foreverhumble19.github.io",
    "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
    "access-control-allow-headers": "Content-Type,Authorization,X-Worker-Token",
    "access-control-max-age": "86400",
    "access-control-expose-headers": "Content-Length,Content-Range,Accept-Ranges",
    "vary": "Origin"
  };
}
async function sha256(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,"0")).join("");
}
function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map(x=>x.toString(16).padStart(2,"0")).join("");
}

const GOOGLE_CLIENT_ID = "909418730233-q64i50aeordlu2fkd782m06lrugbrti1.apps.googleusercontent.com";
async function sessionHash(token, env) {
  if (!env.NOVA_SESSION_SECRET) throw new Error("NOVA_SESSION_SECRET is not configured.");
  return sha256(token + ":" + env.NOVA_SESSION_SECRET);
}
async function sessionUser(request, env) {
  const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token || !env.NOVA_SESSION_SECRET) return null;
  const hash = await sessionHash(token, env);
  return env.DB.prepare(`SELECT u.google_sub,u.email,u.name
    FROM nova_sessions s JOIN nova_users u ON u.google_sub=s.google_sub
    WHERE s.token_hash=? AND s.expires_at > ?`).bind(hash,new Date().toISOString()).first();
}
async function ensureServerRoutingSchema(env) {
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS nova_user_preferences (google_sub TEXT PRIMARY KEY, generation_server TEXT NOT NULL DEFAULT 'colab', updated_at TEXT NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS worker_server_status (server TEXT PRIMARY KEY, state TEXT NOT NULL, detail TEXT, worker_id TEXT, updated_at TEXT NOT NULL)")
  ]);
  try { await env.DB.prepare("ALTER TABLE jobs ADD COLUMN target_server TEXT").run(); }
  catch (e) { if (!String(e).toLowerCase().includes("duplicate column")) throw e; }
  await env.DB.prepare("UPDATE jobs SET target_server='colab' WHERE target_server IS NULL OR target_server=''").run();
}
async function ensureNovaAuthTables(env) {
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS nova_users (google_sub TEXT PRIMARY KEY,email TEXT NOT NULL,name TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS nova_sessions (token_hash TEXT PRIMARY KEY,google_sub TEXT NOT NULL,expires_at TEXT NOT NULL,created_at TEXT NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_nova_sessions_expiry ON nova_sessions(expires_at)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS nova_job_owners (job_id TEXT PRIMARY KEY,google_sub TEXT NOT NULL,created_at TEXT NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_nova_job_owners_user ON nova_job_owners(google_sub)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS nova_published_songs (job_id TEXT PRIMARY KEY,google_sub TEXT NOT NULL,published_at TEXT NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS nova_rename_queue (id TEXT PRIMARY KEY,job_id TEXT NOT NULL UNIQUE,google_sub TEXT NOT NULL,title TEXT NOT NULL,audio_key TEXT NOT NULL,old_filename TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',error TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_nova_rename_status ON nova_rename_queue(status,created_at)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_nova_published_date ON nova_published_songs(published_at)")
  ]);
}

async function ownerJob(request, env, id) {
  const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i,"");
  if (!token) return null;
  const hash = await sha256(token);
  return env.DB.prepare("SELECT * FROM jobs WHERE id=? AND owner_token_hash=?").bind(id,hash).first();
}
function normalizeDuration(value) {
  const key=String(value||"Standard").trim().toLowerCase();
  if(key==="short") return "Short";
  if(key==="extended") return "Extended";
  return "Standard";
}
function validText(v,max) { return typeof v==="string" && v.trim().length>0 && v.trim().length<=max; }
function internal(request,env) {
  return !!env.WORKER_TOKEN && request.headers.get("X-Worker-Token")===env.WORKER_TOKEN;
}
function driveDownloadUrl(fileId) {
  return "https://drive.google.com/uc?export=download&id="+encodeURIComponent(fileId);
}
function b64url(bytes){let s="";for(const b of bytes)s+=String.fromCharCode(b);return btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");}
function pemBytes(pem){const s=String(pem||"").replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g,"");return Uint8Array.from(atob(s),c=>c.charCodeAt(0));}
async function driveToken(env){
 if(!env.GOOGLE_SERVICE_ACCOUNT_JSON)throw new Error("Google Drive credentials are not configured.");
 const a=JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON);if(!a.client_email||!a.private_key)throw new Error("Google service account key is invalid.");
 const now=Math.floor(Date.now()/1000),e=new TextEncoder();
 const h=b64url(e.encode(JSON.stringify({alg:"RS256",typ:"JWT"})));
 const c=b64url(e.encode(JSON.stringify({iss:a.client_email,scope:"https://www.googleapis.com/auth/drive",aud:"https://oauth2.googleapis.com/token",iat:now,exp:now+3600})));
 const u=h+"."+c,k=await crypto.subtle.importKey("pkcs8",pemBytes(a.private_key),{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
 const sig=await crypto.subtle.sign("RSASSA-PKCS1-v1_5",k,e.encode(u));
 const r=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion:u+"."+b64url(new Uint8Array(sig))})});
 const d=await r.json().catch(()=>({}));if(!r.ok||!d.access_token)throw new Error("Google Drive authorization failed.");return d.access_token;
}
async function renameDriveMp3(env,id,newName){
 if(!id)throw new Error("This song has no stored Google Drive MP3 to rename.");
 if(!env.GOOGLE_DRIVE_FOLDER_ID)throw new Error("Google Drive folder is not configured.");
 const token=await driveToken(env),base="https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(id);
 const check=await fetch(base+"?fields=id,name,parents,trashed&supportsAllDrives=true",{headers:{Authorization:"Bearer "+token}});
 const meta=await check.json().catch(()=>({}));
 if(!check.ok)throw new Error(check.status===404?"The MP3 was not found in Google Drive.":"Could not verify the MP3 in Google Drive.");
 if(meta.trashed)throw new Error("This MP3 is in the Google Drive trash and cannot be renamed.");
 if(!Array.isArray(meta.parents)||!meta.parents.includes(env.GOOGLE_DRIVE_FOLDER_ID))throw new Error("The MP3 is not inside Nova's configured Songs folder. Nothing was renamed.");
 const update=await fetch(base+"?fields=id,name&supportsAllDrives=true",{method:"PATCH",headers:{Authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify({name:newName})});
 const result=await update.json().catch(()=>({}));
 if(!update.ok||!result.id)throw new Error("Google Drive could not rename the MP3.");
 const verify=await fetch(base+"?fields=id,name,parents,trashed&supportsAllDrives=true",{headers:{Authorization:"Bearer "+token}});
 const confirmed=await verify.json().catch(()=>({}));
 if(!verify.ok||confirmed.name!==newName||confirmed.trashed)throw new Error("Google Drive did not confirm the new MP3 filename. Please refresh Drive and try again.");
 return confirmed.name;
}
const SONG_PACKAGES_FOLDER_ID = "1n2BSlgQ2LX0PgDWoAiGMJxoygpnkiXDr";

async function findDriveSongPackage(env,jobId,token){
 const account=JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON||"{}");
 const email=String(account.client_email||"");
 const q="'"+SONG_PACKAGES_FOLDER_ID+"' in parents and mimeType='application/json' and trashed=false";
 let pageToken="";
 do {
  const params=new URLSearchParams({q,pageSize:"100",corpora:"allDrives",includeItemsFromAllDrives:"true",supportsAllDrives:"true",fields:"nextPageToken,files(id,name,parents,mimeType,trashed)"});
  if(pageToken)params.set("pageToken",pageToken);
  const listed=await fetch("https://www.googleapis.com/drive/v3/files?"+params,{headers:{Authorization:"Bearer "+token}});
  const data=await listed.json().catch(()=>({}));
  if(!listed.ok)throw new Error("Could not search your Song Packages folder in Google Drive. Confirm the service account has Editor access.");
  for(const file of (data.files||[])){
   if(!Array.isArray(file.parents)||!file.parents.includes(SONG_PACKAGES_FOLDER_ID))continue;
   const r=await fetch("https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(file.id)+"?alt=media&supportsAllDrives=true",{headers:{Authorization:"Bearer "+token}});
   if(!r.ok)continue;
   let pkg;try{pkg=await r.json();}catch{continue;}
   if(String(pkg.project_id||"")===String(jobId))return {id:file.id,name:file.name,package:pkg,token,email};
  }
  pageToken=data.nextPageToken||"";
 } while(pageToken);
 throw new Error("Nova could not find this song's JSON package inside your confirmed Song Packages folder. Check that the package belongs to this song and that the service account has Editor access.");
}
async function updateDriveSongPackage(found,title,audioFilename,jobId){
 const pkg={...found.package,title,audio_file:audioFilename};
 const safeBase=title.replace(/[^A-Za-z0-9 _-]+/g,"").trim().replace(/[ _-]+/g,"_").replace(/^_+|_+$/g,"").slice(0,70)||"Nova_Song";
 const newName=safeBase+"_"+jobId+".json";
 const base="https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(found.id);
 const content=await fetch("https://www.googleapis.com/upload/drive/v3/files/"+encodeURIComponent(found.id)+"?uploadType=media&supportsAllDrives=true",{method:"PATCH",headers:{Authorization:"Bearer "+found.token,"content-type":"application/json; charset=utf-8"},body:JSON.stringify(pkg)});
 if(!content.ok)throw new Error("Google Drive could not update the JSON song package. Check Editor access to Song Packages.");
 const renamed=await fetch(base+"?fields=id,name&supportsAllDrives=true",{method:"PATCH",headers:{Authorization:"Bearer "+found.token,"content-type":"application/json"},body:JSON.stringify({name:newName})});
 const meta=await renamed.json().catch(()=>({}));
 if(!renamed.ok||meta.name!==newName)throw new Error("Google Drive updated the JSON contents but could not verify its new filename.");
 const verify=await fetch(base+"?alt=media&supportsAllDrives=true",{headers:{Authorization:"Bearer "+found.token}});
 const confirmed=await verify.json().catch(()=>({}));
 if(!verify.ok||confirmed.project_id!==jobId||confirmed.title!==title||confirmed.audio_file!==audioFilename)
  throw new Error("Google Drive could not verify the updated JSON title and MP3 filename.");
 return {id:found.id,name:newName};
}
async function deleteDriveMp3(env,id){
 if(!id)return;if(!env.GOOGLE_DRIVE_FOLDER_ID)throw new Error("Google Drive folder is not configured.");
 const token=await driveToken(env),base="https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(id);
 const r=await fetch(base+"?fields=id,parents,trashed",{headers:{Authorization:"Bearer "+token}});
 if(r.status===404)return;const meta=await r.json().catch(()=>({}));
 if(!r.ok)throw new Error("Could not verify the MP3 in Google Drive.");if(meta.trashed)return;
 if(!Array.isArray(meta.parents)||!meta.parents.includes(env.GOOGLE_DRIVE_FOLDER_ID))throw new Error("The MP3 is not inside Nova's configured Songs folder. Nothing was deleted.");
 const del=await fetch(base,{method:"DELETE",headers:{Authorization:"Bearer "+token}});
 if(!del.ok&&del.status!==404)throw new Error("Google Drive could not delete the MP3.");
}

async function handle(request,env) {
  const headers=cors(request,env);
  if(!headers) return response({error:"Origin not allowed"},403);
  if(request.method==="OPTIONS") return new Response(null,{status:204,headers});
  const url=new URL(request.url), path=url.pathname;
   if(path==="/api/health" && request.method==="GET") return response({ok:true,service:"Humble Music Queue API"},200,headers);

   // Public Discover exposes only songs their signed-in creators explicitly publish.
   if(path==="/api/discover" && request.method==="GET") {
     await ensureNovaAuthTables(env);
     const rows=await env.DB.prepare(`SELECT j.id AS job_id,j.title,j.genre,j.vocal,j.mood,j.duration,j.bpm,j.audio_filename,p.published_at,u.name AS creator_name
       FROM nova_published_songs p JOIN jobs j ON j.id=p.job_id
       LEFT JOIN nova_users u ON u.google_sub=p.google_sub
       WHERE j.status='generated' AND j.audio_key IS NOT NULL
       ORDER BY p.published_at DESC LIMIT 200`).all();
     return response({songs:(rows.results||[]).map(j=>({job_id:j.job_id,title:j.title,genre:j.genre||"",vocal:j.vocal||"",mood:j.mood||"",
       duration:j.duration||"",bpm:j.bpm||null,audio_file:j.audio_filename||"song.mp3",
       audio_url:"/api/discover/audio/"+encodeURIComponent(j.job_id),
       creator_name:j.creator_name||"Nova creator",published_at:j.published_at||""}))},200,headers);
   }

  // Stream MP3s through the authenticated Google Drive API so playback
  // does not depend on Drive's public-download confirmation page.
   const publicAudioMatch=path.match(/^\/api\/discover\/audio\/([0-9a-f-]{36})$/i);
   if(publicAudioMatch && (request.method==="GET" || request.method==="HEAD")) {
     await ensureNovaAuthTables(env);
     const published=await env.DB.prepare("SELECT j.audio_key FROM jobs j JOIN nova_published_songs p ON p.job_id=j.id WHERE j.id=? AND j.status='generated' AND j.audio_key IS NOT NULL").bind(publicAudioMatch[1]).first();
     if(!published?.audio_key) return response({error:"This song is not publicly available."},404,headers);
     let upstream;
     try {
       const token=await driveToken(env),upstreamHeaders=new Headers({Authorization:"Bearer "+token});
       const range=request.headers.get("Range");if(range)upstreamHeaders.set("Range",range);
       upstream=await fetch("https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(published.audio_key)+"?alt=media",{method:"GET",headers:upstreamHeaders});
     } catch { return response({error:"Could not authorize or reach the public song."},502,headers); }
     if(!upstream.ok && upstream.status!==206) return response({error:"Google Drive could not stream this public song.",drive_status:upstream.status},502,headers);
     const audioHeaders=new Headers(headers);
     audioHeaders.set("content-type",upstream.headers.get("content-type")||"audio/mpeg");
     audioHeaders.set("content-disposition","inline; filename=\"nova-public-song.mp3\"");
     audioHeaders.set("cache-control","public, max-age=300");
     audioHeaders.set("accept-ranges",upstream.headers.get("accept-ranges")||"bytes");
     for(const name of ["content-length","content-range"]){const value=upstream.headers.get(name);if(value)audioHeaders.set(name,value);}
     return new Response(request.method==="HEAD"?null:upstream.body,{status:upstream.status===206?206:200,headers:audioHeaders});
   }

     const libraryAudioMatch=path.match(/^\/api\/library\/audio\/([A-Za-z0-9_-]{10,})$/);
  if(libraryAudioMatch && (request.method==="GET" || request.method==="HEAD")) {
    const fileId=libraryAudioMatch[1];
    let upstream;
    try {
      const token=await driveToken(env);
      const upstreamHeaders=new Headers({Authorization:"Bearer "+token});
      const range=request.headers.get("Range");
      if(range) upstreamHeaders.set("Range",range);
      upstream=await fetch("https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(fileId)+"?alt=media",{
        method:"GET",headers:upstreamHeaders
      });
    } catch {
      return response({error:"Could not authorize or reach the stored audio file."},502,headers);
    }
    if(!upstream.ok && upstream.status!==206) {
      const driveError=await upstream.clone().json().catch(()=>({}));
      const driveReason=String(driveError?.error?.message||driveError?.error?.errors?.[0]?.reason||"No additional details").slice(0,240);
      return response({
        error:upstream.status===404?"The stored audio file was not found or is not shared with Nova's Drive service account.":"Google Drive could not stream the stored audio file.",
        drive_status:upstream.status,
        drive_reason:driveReason
      },upstream.status===404?404:502,headers);
    }
    const audioHeaders=new Headers(headers);
    audioHeaders.set("content-type",upstream.headers.get("content-type")||"audio/mpeg");
    audioHeaders.set("content-disposition","inline; filename=\"nova-audio.mp3\"");
    audioHeaders.set("cache-control","private, max-age=300");
    audioHeaders.set("accept-ranges",upstream.headers.get("accept-ranges")||"bytes");
    for(const name of ["content-length","content-range"]) {
      const value=upstream.headers.get(name);
      if(value) audioHeaders.set(name,value);
    }
    return new Response(request.method==="HEAD"?null:upstream.body,{
      status:upstream.status===206?206:200,headers:audioHeaders
    });
  }


  if(path==="/api/auth/google" && request.method==="POST") {
    if(!env.NOVA_SESSION_SECRET) return response({error:"Account sign-in is not configured yet."},503,headers);
    let body; try { body=await request.json(); } catch { return response({error:"Invalid sign-in response."},400,headers); }
    const credential=String(body.credential||"");
    if(!credential || credential.length>10000) return response({error:"Google sign-in response is missing or invalid."},400,headers);
    let google;
    try {
      const check=await fetch("https://oauth2.googleapis.com/tokeninfo?id_token="+encodeURIComponent(credential));
      google=await check.json();
      if(!check.ok) throw new Error("Google could not verify this sign-in.");
    } catch { return response({error:"Google sign-in could not be verified. Please try again."},401,headers); }
    const verified=google.aud===GOOGLE_CLIENT_ID &&
      ["accounts.google.com","https://accounts.google.com"].includes(google.iss) &&
      google.email_verified==="true" && Number(google.exp)*1000>Date.now() &&
      typeof google.sub==="string" && typeof google.email==="string";
    if(!verified) return response({error:"Google account verification failed. Please sign in again."},401,headers);
    await ensureNovaAuthTables(env);
    const now=new Date().toISOString();
    await env.DB.prepare("INSERT INTO nova_users (google_sub,email,name,created_at,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(google_sub) DO UPDATE SET email=excluded.email,name=excluded.name,updated_at=excluded.updated_at")
      .bind(google.sub,google.email,String(google.name||"").slice(0,120),now,now).run();
    const token=randomToken(), hash=await sessionHash(token,env);
    const expires=new Date(Date.now()+7*24*60*60*1000).toISOString();
    await env.DB.prepare("INSERT INTO nova_sessions (token_hash,google_sub,expires_at,created_at) VALUES (?,?,?,?)")
      .bind(hash,google.sub,expires,now).run();
    return response({session_token:token,expires_at:expires,user:{email:google.email,name:google.name||""}},200,headers);
  }
  if(path==="/api/me/generation-server" && (request.method==="GET" || request.method==="PUT")) {
    const user=await sessionUser(request,env);
    if(!user)return response({error:"Please sign in to choose your generation server."},401,headers);
    await ensureServerRoutingSchema(env);
    if(request.method==="PUT") {
      let body;try{body=await request.json();}catch{return response({error:"Invalid JSON."},400,headers);}
      const server=String(body.server||"").toLowerCase();
      if(!["colab","kaggle"].includes(server))return response({error:"Choose either Colab or Kaggle."},400,headers);
      const now=new Date().toISOString();
      await env.DB.prepare("INSERT INTO nova_user_preferences (google_sub,generation_server,updated_at) VALUES (?,?,?) ON CONFLICT(google_sub) DO UPDATE SET generation_server=excluded.generation_server,updated_at=excluded.updated_at").bind(user.google_sub,server,now).run();
      return response({ok:true,server,message:"Your generation server preference has been saved. It applies to new song requests."},200,headers);
    }
    const row=await env.DB.prepare("SELECT generation_server FROM nova_user_preferences WHERE google_sub=?").bind(user.google_sub).first();
    return response({server:row?.generation_server||"colab"},200,headers);
  }
  if(path==="/api/me/generation-server/start" && request.method==="POST") {
    const user=await sessionUser(request,env);
    if(!user)return response({error:"Please sign in to start your Premium Server."},401,headers);
    await ensureServerRoutingSchema(env);
    const preference=await env.DB.prepare("SELECT generation_server FROM nova_user_preferences WHERE google_sub=?").bind(user.google_sub).first();
    let body={};try{body=await request.json();}catch{}
    if(body.job_id){
      const linkedJob=await env.DB.prepare("SELECT j.target_server,o.google_sub FROM jobs j JOIN nova_job_owners o ON o.job_id=j.id WHERE j.id=?").bind(String(body.job_id)).first();
      if(!linkedJob||linkedJob.google_sub!==user.google_sub||linkedJob.target_server!=="kaggle")return response({error:"This approved song is not assigned to your Premium Server."},403,headers);
    }else if(preference?.generation_server!=="kaggle"){
      return response({error:"Choose Premium Server first, then try again."},409,headers);
    }
    const existing=await env.DB.prepare("SELECT state,updated_at FROM worker_server_status WHERE server='kaggle'").first();
    if(existing && ["starting","online","busy"].includes(existing.state)){
      const age=Date.now()-new Date(existing.updated_at).getTime();
      const staleAfter=existing.state==="starting"?15*60*1000:2*60*60*1000;
      if(Number.isFinite(age)&&age<=staleAfter)return response({ok:true,state:existing.state,message:existing.state==="starting"?"Your Premium Server is already starting. Your song is safely queued.":"Your Premium Server is already running. Your song is safely queued."},202,headers);
    }
    if(!env.GITHUB_ACTIONS_TOKEN)return response({error:"Your Premium Server is not ready to start yet. Please try again later."},503,headers);
    const dispatch=await fetch("https://api.github.com/repos/foreverhumble19/humble-ai-music-studio/actions/workflows/kaggle-worker-2-on-demand.yml/dispatches",{
      method:"POST",headers:{Authorization:"Bearer "+env.GITHUB_ACTIONS_TOKEN,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","Content-Type":"application/json","User-Agent":"Nova-Music-Studio-Worker"},
      body:JSON.stringify({ref:"main",inputs:{mode:"launch"}})
    });
    if(!dispatch.ok){const detail=(await dispatch.text().catch(()=> "")).slice(0,500);console.error("Premium Server start failed:",dispatch.status,detail);return response({error:dispatch.status===401||dispatch.status===403?"We couldn’t start your Premium Server. Please try again in a moment.":"Your Premium Server couldn’t start right now. Please try again shortly."},502,headers);}
    const now=new Date().toISOString();
    await env.DB.prepare("INSERT INTO worker_server_status (server,state,detail,worker_id,updated_at) VALUES ('kaggle','starting','Your Premium Server is starting. Waiting for it to be ready.','nova-kaggle-worker-2',?) ON CONFLICT(server) DO UPDATE SET state='starting',detail=excluded.detail,worker_id=excluded.worker_id,updated_at=excluded.updated_at").bind(now).run();
    return response({ok:true,state:"starting",message:"Your Premium Server is starting. This may take a few minutes."},202,headers);
  }

  if(path==="/api/me" && request.method==="GET") {
    const user=await sessionUser(request,env);
    if(!user) return response({error:"Please sign in again."},401,headers);
    return response({user:{email:user.email,name:user.name||""}},200,headers);
  }
   const renameSongMatch=path.match(/^\/api\/me\/jobs\/([0-9a-f-]+)\/rename$/i);
   if(renameSongMatch && request.method==="POST") {
     const user=await sessionUser(request,env);
     if(!user)return response({error:"Please sign in again."},401,headers);
     await ensureNovaAuthTables(env);
     let body;try{body=await request.json();}catch{return response({error:"Invalid JSON"},400,headers);}
     const title=String(body.title||"").trim();
     if(!validText(title,80))return response({error:"Song title is required (maximum 80 characters)."},400,headers);
     const owned=await env.DB.prepare("SELECT j.id,j.title,j.audio_key,j.audio_filename FROM nova_job_owners o JOIN jobs j ON j.id=o.job_id WHERE o.google_sub=? AND o.job_id=? AND j.status='generated' AND j.audio_key IS NOT NULL").bind(user.google_sub,renameSongMatch[1]).first();
     if(!owned)return response({error:"Completed song not found in your account."},404,headers);
     if(!owned.audio_filename)return response({error:"This song has no saved MP3 filename."},409,headers);
     if(title===owned.title)return response({ok:true,status:"completed",title,audio_filename:owned.audio_filename,message:"The song already has this title."},200,headers);
     if(!env.GOOGLE_SERVICE_ACCOUNT_JSON||!env.GOOGLE_DRIVE_FOLDER_ID)return response({error:"Cloudflare Google Drive credentials or Songs folder configuration is missing."},503,headers);
     const safeBase=title.replace(/[^A-Za-z0-9 _-]+/g,"").trim().replace(/[ _-]+/g,"_").replace(/^_+|_+$/g,"").slice(0,70)||"Nova_Song";
     const audioFilename=safeBase+"_"+owned.id+".mp3";
     let found=null,mp3Renamed=false;
     try {
       const token=await driveToken(env);
       found=await findDriveSongPackage(env,owned.id,token);
       await updateDriveSongPackage(found,title,audioFilename,owned.id);
       await renameDriveMp3(env,owned.audio_key,audioFilename);
       mp3Renamed=true;
       const now=new Date().toISOString();
       const saved=await env.DB.prepare("UPDATE jobs SET title=?,audio_filename=?,updated_at=? WHERE id=? AND audio_key=? AND status='generated'").bind(title,audioFilename,now,owned.id,owned.audio_key).run();
       if(!saved.meta?.changes)throw new Error("Google Drive was renamed, but Nova's database did not confirm the update. Please retry or contact support.");
       await env.DB.prepare("UPDATE nova_rename_queue SET status='completed',error=NULL,updated_at=? WHERE job_id=?").bind(now,owned.id).run();
       return response({ok:true,status:"completed",title,audio_filename:audioFilename,message:"MP3, JSON package, and Nova library were updated."},200,headers);
     } catch(error) {
       const rollbackErrors=[];
       if(owned.audio_key) {
         try { await renameDriveMp3(env,owned.audio_key,owned.audio_filename); }
         catch(rollbackError) { rollbackErrors.push("MP3 rollback failed: "+String(rollbackError.message||rollbackError)); }
       }
       if(found) {
         try { await updateDriveSongPackage(found,owned.title,owned.audio_filename,owned.id); }
         catch(rollbackError) { rollbackErrors.push("JSON package rollback failed: "+String(rollbackError.message||rollbackError)); }
       }
       const detail=String(error.message||error);
       return response({error:rollbackErrors.length?detail+" "+rollbackErrors.join(" "):detail},502,headers);
     }
   }
   const renameStatusMatch=path.match(/^\/api\/me\/jobs\/([0-9a-f-]+)\/rename$/i);
   if(renameStatusMatch && request.method==="GET") {
     const user=await sessionUser(request,env);if(!user)return response({error:"Please sign in again."},401,headers);
     await ensureNovaAuthTables(env);
     const row=await env.DB.prepare("SELECT j.title,j.audio_filename FROM nova_job_owners o JOIN jobs j ON j.id=o.job_id WHERE j.id=? AND o.google_sub=? AND j.status='generated'").bind(renameStatusMatch[1],user.google_sub).first();
     if(!row)return response({status:"none"},200,headers);
     return response({status:"completed",title:row.title,audio_filename:row.audio_filename||null},200,headers);
   }

   const publishSongMatch=path.match(/^\/api\/me\/jobs\/([0-9a-f-]+)\/publish$/i);
   if(publishSongMatch && request.method==="POST") {
     const user=await sessionUser(request,env);if(!user)return response({error:"Please sign in to publish your music."},401,headers);
     await ensureNovaAuthTables(env);
     const jobId=publishSongMatch[1];
     const owned=await env.DB.prepare("SELECT j.id FROM nova_job_owners o JOIN jobs j ON j.id=o.job_id WHERE o.google_sub=? AND o.job_id=? AND j.status='generated' AND j.audio_key IS NOT NULL").bind(user.google_sub,jobId).first();
     if(!owned)return response({error:"Only a completed song in your account can be published."},404,headers);
     const now=new Date().toISOString();
     await env.DB.prepare("INSERT INTO nova_published_songs (job_id,google_sub,published_at) VALUES (?,?,?) ON CONFLICT(job_id) DO UPDATE SET google_sub=excluded.google_sub,published_at=excluded.published_at").bind(jobId,user.google_sub,now).run();
     return response({ok:true,is_public:true,published_at:now},200,headers);
   }
   const unpublishSongMatch=path.match(/^\/api\/me\/jobs\/([0-9a-f-]+)\/unpublish$/i);
   if(unpublishSongMatch && request.method==="POST") {
     const user=await sessionUser(request,env);if(!user)return response({error:"Please sign in to manage your music."},401,headers);
     await ensureNovaAuthTables(env);
     const result=await env.DB.prepare("DELETE FROM nova_published_songs WHERE job_id=? AND google_sub=?").bind(unpublishSongMatch[1],user.google_sub).run();
     if(!result.meta?.changes)return response({error:"Published song not found in your account."},404,headers);
     return response({ok:true,is_public:false},200,headers);
   }

     const deleteSongMatch=path.match(/^\/api\/me\/jobs\/([0-9a-f-]+)$/i);
  if(deleteSongMatch&&request.method==="DELETE"){
    const user=await sessionUser(request,env);if(!user)return response({error:"Please sign in again."},401,headers);
    await ensureNovaAuthTables(env);const jobId=deleteSongMatch[1];
    const owned=await env.DB.prepare("SELECT j.audio_key FROM nova_job_owners o JOIN jobs j ON j.id=o.job_id WHERE o.google_sub=? AND o.job_id=?").bind(user.google_sub,jobId).first();
    if(!owned)return response({error:"Song not found in your library."},404,headers);
    try{if(owned.audio_key)await deleteDriveMp3(env,owned.audio_key);}catch(error){return response({error:error.message||"Google Drive deletion failed; library entry was kept."},502,headers);}
    await env.DB.prepare("DELETE FROM nova_published_songs WHERE google_sub=? AND job_id=?").bind(user.google_sub,jobId).run();
     await env.DB.prepare("DELETE FROM nova_job_owners WHERE google_sub=? AND job_id=?").bind(user.google_sub,jobId).run();
    return response({ok:true,deleted:true},200,headers);
  }

  if(path==="/api/me/jobs" && request.method==="GET") {
    const user=await sessionUser(request,env);
    if(!user) return response({error:"Please sign in again."},401,headers);
    await ensureNovaAuthTables(env);
    const rows=await env.DB.prepare(`SELECT j.id AS job_id,j.title,j.genre,j.vocal,j.mood,j.duration,j.bpm,j.lyrics,j.lyrics_language,j.status,j.audio_filename,j.audio_key,j.generated_at,j.updated_at
      FROM nova_job_owners o JOIN jobs j ON j.id=o.job_id
      WHERE o.google_sub=? AND j.status='generated' ORDER BY COALESCE(j.generated_at,j.updated_at) DESC LIMIT 200`)
      .bind(user.google_sub).all();
    return response({songs:(rows.results||[]).map(j=>({id:j.job_id,job_id:j.job_id,title:j.title,genre:j.genre,vocal:j.vocal,
      mood:j.mood||"",duration:j.duration||"",bpm:j.bpm||null,lyrics:j.lyrics||"",lyrics_language:j.lyrics_language||"",
      status:j.status,audio_file:j.audio_filename||"song.mp3",audio_url:j.audio_key?driveDownloadUrl(j.audio_key):null,
      generated_at:j.generated_at||j.updated_at||""}))},200,headers);
  }

  if(path==="/api/lyrics" && request.method==="POST") {
    if(!env.GEMINI_API_KEY) return response({error:"Mia's AI connection is not configured on the server."},503,headers);
    let body; try { body=await request.json(); } catch { return response({error:"Invalid JSON"},400,headers); }
    const mode=String(body.mode||"");
    if(!["generate","improve"].includes(mode)) return response({error:"Choose generate or improve."},400,headers);
    const title=String(body.title||"").trim().slice(0,80);
    const idea=String(body.idea||"").trim().slice(0,1500);
    const draft=String(body.lyrics||"").trim().slice(0,12000);
    if(!title) return response({error:"Song title is required."},400,headers);
    if(mode==="improve" && draft.length<20) return response({error:"Paste your draft lyrics first (at least 20 characters)."},400,headers);
    const ip=request.headers.get("CF-Connecting-IP")||"unknown";
    const ipHash=await sha256(ip);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS lyric_requests (id TEXT PRIMARY KEY, ip_hash TEXT NOT NULL, created_at TEXT NOT NULL)").run();
    const usage=await env.DB.prepare("SELECT COUNT(*) AS n FROM lyric_requests WHERE ip_hash=? AND created_at >= datetime('now','-1 day')").bind(ipHash).first();
    if((usage?.n||0)>=8) return response({error:"Mia's daily lyric request limit has been reached for this connection. Please try again tomorrow."},429,headers);
    const now=new Date().toISOString();
    await env.DB.prepare("INSERT INTO lyric_requests (id,ip_hash,created_at) VALUES (?,?,?)").bind(crypto.randomUUID(),ipHash,now).run();
    const details=[
      "Song title: "+title,
      "Song concept: "+(idea||"Create a memorable song that fits the title."),
      "Genre: "+String(body.genre||"Pop").slice(0,80),
      "Mood: "+String(body.mood||"Powerful").slice(0,80),
      "Tempo: "+String(body.bpm||120)+" BPM",
      "Duration target: "+String(body.duration||"Standard"),
      "Vocal arrangement: "+String(body.vocal||"Male"),
      "Lyrics language: "+String(body.lyrics_language||"English")
    ].join("\n");
    const system=mode==="generate"
      ? "You are Mia, a professional hit songwriter at Humble AI Music Studio. Write original, catchy, emotionally clear, singable song lyrics. Respect the requested language, vocal arrangement, genre, mood and concept. Build a memorable chorus/hook, varied verses, and a natural song structure suitable for the requested duration. Avoid clichés, recycled lines, filler, references to existing artists, and copying known songs. Return only the complete lyrics with a title and clear section labels such as [Verse 1], [Pre-Chorus], [Chorus], [Verse 2], [Bridge], [Final Chorus]."
      : "You are Mia, a professional lyric editor at Humble AI Music Studio. Improve the supplied draft while preserving its core meaning, story, emotional intent, and distinctive ideas. Strengthen rhyme, rhythm, natural phrasing, imagery, flow and chorus memorability. Do not merely replace words with synonyms. Do not copy known songs or add commentary. Return only the complete revised lyrics with title and clear section labels.";
    const input=mode==="generate"
      ? "Write the full song lyrics using these details:\n"+details
      : "Improve these draft lyrics using the song details below. Keep the original intent and strongest ideas.\n"+details+"\n\nDRAFT LYRICS:\n"+draft;
    const model=env.GEMINI_MODEL||"gemini-3.8-flash";
    let aiResponse;
    try {
      aiResponse=await fetch("https://generativelanguage.googleapis.com/v1beta/models/"+encodeURIComponent(model)+":generateContent",{
        method:"POST",
        headers:{"content-type":"application/json","x-goog-api-key":env.GEMINI_API_KEY},
        body:JSON.stringify({
          systemInstruction:{parts:[{text:system}]},
          contents:[{role:"user",parts:[{text:input}]}],
          generationConfig:{maxOutputTokens:5000,temperature:0.9}
        })
      });
    } catch { return response({error:"Mia could not reach Gemini. Please try again."},502,headers); }
    const aiData=await aiResponse.json().catch(()=>({}));
    if(!aiResponse.ok) {
      const msg=aiData?.error?.message||"Gemini could not complete the lyrics request.";
      return response({error:aiResponse.status===429?"Gemini is busy or its free usage limit was reached. Please wait and try again.":msg.slice(0,300)},aiResponse.status===429?429:502,headers);
    }
    const parts=aiData?.candidates?.flatMap(candidate=>candidate?.content?.parts||[])||[];
    const lyrics=parts.filter(part=>typeof part.text==="string").map(part=>part.text).join("\\n").trim();
    if(!lyrics) {
      const reason=aiData?.candidates?.[0]?.finishReason||aiData?.promptFeedback?.blockReason||"no text parts";
      return response({error:"Mia received no usable text from Gemini ("+String(reason)+"). Please try again."},502,headers);
    }
    return response({lyrics,mode,model},200,headers);
  }

  if(path==="/api/worker/status" && request.method==="GET") {
    await ensureServerRoutingSchema(env);
    const server=String(url.searchParams.get("server")||"colab").toLowerCase();
    if(!["colab","kaggle"].includes(server))return response({error:"Unknown generation server."},400,headers);
    const row=await env.DB.prepare("SELECT server,state,detail,worker_id,updated_at FROM worker_server_status WHERE server=?").bind(server).first();
    if(!row)return response({server,state:"offline",detail:server==="colab"?"Your Default Server is not connected yet.":"Your Premium Server is not running yet. Press Start Premium Server to turn it on."},200,headers);
    const age=Date.now()-new Date(row.updated_at).getTime(),staleAfter=row.state==="busy"?2*60*60*1000:row.state==="starting"?15*60*1000:120000;
    if(!Number.isFinite(age)||age>staleAfter)return response({server,state:"offline",detail:"We haven’t heard from this server recently.",updated_at:row.updated_at},200,headers);
    return response(row,200,headers);
  }

  if(path==="/api/jobs" && request.method==="POST") {
    let body; try { body=await request.json(); } catch { return response({error:"Invalid JSON"},400,headers); }
    const title=String(body.title||"").trim(), lyrics=String(body.lyrics||"").trim();
    if(!validText(title,80)) return response({error:"Song title is required (max 80 characters)."},400,headers);
    const instrumental=String(body.vocal||"").toLowerCase()==="instrumental";
    if(!instrumental && !validText(lyrics,12000)) return response({error:"Lyrics are required before submitting for approval."},400,headers);
    if(instrumental && lyrics.length>12000) return response({error:"Lyrics field is too long."},400,headers);
    // Calculate the connection hash for every submission; signed-in users use their
    // account quota, while anonymous visitors use the IP quota.
    const ip=request.headers.get("CF-Connecting-IP")||"unknown";
    const ipHash=await sha256(ip);
    let signedInUser=null;
    if(request.headers.get("Authorization")) {
      await ensureNovaAuthTables(env);
      signedInUser=await sessionUser(request,env);
    }
    if(signedInUser) {
      const usage=await env.DB.prepare(`SELECT COUNT(*) AS n FROM jobs j
        JOIN nova_job_owners o ON o.job_id=j.id
        WHERE o.google_sub=? AND j.created_at >= datetime('now','-1 day')`)
        .bind(signedInUser.google_sub).first();
      if((usage?.n||0)>=20) return response({error:"Your daily song submission limit is 20 songs per account. Please try again when older submissions are outside the 24-hour window."},429,headers);
    } else {
      const count=await env.DB.prepare("SELECT COUNT(*) AS n FROM jobs WHERE ip_hash=? AND created_at >= datetime('now','-1 day')").bind(ipHash).first();
      if((count?.n||0)>=5) return response({error:"Daily request limit reached for this internet connection (5 songs per 24 hours). Sign in to use your personal account limit."},429,headers);
    }
    await ensureServerRoutingSchema(env);
    const requestedServer=String(body.target_server||"").toLowerCase();
    if(requestedServer && !["colab","kaggle"].includes(requestedServer))return response({error:"Choose either Colab or Kaggle for this song."},400,headers);
    let targetServer="colab";
    if(signedInUser) {
      const pref=await env.DB.prepare("SELECT generation_server FROM nova_user_preferences WHERE google_sub=?").bind(signedInUser.google_sub).first();
      targetServer=pref?.generation_server==="kaggle"?"kaggle":"colab";
    }
    if(requestedServer)targetServer=requestedServer;
    const id=crypto.randomUUID(), token=randomToken(), tokenHash=await sha256(token);
    const now=new Date().toISOString();
    await env.DB.prepare("INSERT INTO jobs (id,owner_token_hash,ip_hash,title,idea,genre,mood,vocal,duration,bpm,lyrics,lyrics_language,status,created_at,updated_at,target_server) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(id,tokenHash,ipHash,title,String(body.idea||"").slice(0,1500),String(body.genre||"Pop").slice(0,80),
        String(body.mood||"Emotional").slice(0,80),String(body.vocal||"Female").slice(0,40),
        normalizeDuration(body.duration),Math.max(50,Math.min(220,Number(body.bpm)||120)),
        lyrics,String(body.lyrics_language||"English").slice(0,30),"awaiting_approval",now,now,targetServer).run();
    if(signedInUser) {
      await env.DB.prepare("INSERT INTO nova_job_owners (job_id,google_sub,created_at) VALUES (?,?,?)")
        .bind(id,signedInUser.google_sub,now).run();
    }
    return response({job_id:id,access_token:token,status:"awaiting_approval"},201,headers);
  }

  const publicMatch=path.match(/^\/api\/jobs\/([0-9a-f-]+)(\/approve|\/audio)?$/i);
  if(publicMatch) {
    const id=publicMatch[1], action=publicMatch[2]||"";
    const job=await ownerJob(request,env,id);
    if(!job) return response({error:"Job not found or access token invalid."},404,headers);
    if(action==="/approve" && request.method==="POST") {
      if(job.status!=="awaiting_approval") return response({error:"This job is not awaiting approval.",status:job.status},409,headers);
      const now=new Date().toISOString();
      await env.DB.prepare("UPDATE jobs SET status='approved',lyrics_approved=1,approved_at=?,updated_at=? WHERE id=? AND status='awaiting_approval'").bind(now,now,id).run();
      return response({job_id:id,status:"approved",message:"Lyrics approved. Added to the production queue."},200,headers);
    }
    if(action==="/audio" && request.method==="GET") {
      if(job.status!=="generated" || !job.audio_key) return response({error:"Audio is not ready yet.",status:job.status},409,headers);
      return Response.redirect(driveDownloadUrl(job.audio_key),302);
    }
    if(request.method==="GET") {
      const audioUrl=job.status==="generated"&&job.audio_key?driveDownloadUrl(job.audio_key):null;
      let queuePosition=null,queueTotal=0;
      if(job.status==="approved") {
        const ahead=await env.DB.prepare(`SELECT COUNT(*) AS n FROM jobs
          WHERE target_server=? AND status IN ('approved','processing') AND created_at < ?`).bind(job.target_server||"colab",job.created_at).first();
        const total=await env.DB.prepare("SELECT COUNT(*) AS n FROM jobs WHERE target_server=? AND status IN ('approved','processing')").bind(job.target_server||"colab").first();
        queuePosition=(ahead?.n||0)+1;
        queueTotal=total?.n||0;
      } else if(job.status==="processing") {
        const total=await env.DB.prepare("SELECT COUNT(*) AS n FROM jobs WHERE target_server=? AND status IN ('approved','processing')").bind(job.target_server||"colab").first();
        queueTotal=total?.n||0;
      }
      return response({job_id:id,title:job.title,status:job.status,target_server:job.target_server||"colab",lyrics_approved:!!job.lyrics_approved,
        queue_position:queuePosition,queue_total:queueTotal,
        created_at:job.created_at,updated_at:job.updated_at,generated_at:job.generated_at,
        audio_url:audioUrl,audio_filename:job.audio_filename||null,
        error:job.status==="failed"?job.error:null},200,headers);
    }
  }

  if(path.startsWith("/internal/")) {
    if(!internal(request,env)) return response({error:"Unauthorized worker"},401,headers);
    if(path==="/internal/test-job" && request.method==="POST") {
      let body; try { body=await request.json(); } catch { return response({error:"Invalid JSON"},400,headers); }
      const title=String(body.title||"").trim(), lyrics=String(body.lyrics||"").trim();
      if(!validText(title,80)) return response({error:"Song title is required (max 80 characters)."},400,headers);
      const vocal=String(body.vocal||"Female").slice(0,40);
      const instrumental=vocal.toLowerCase()==="instrumental";
      if(!instrumental && !validText(lyrics,12000)) return response({error:"Lyrics are required for a vocal test song."},400,headers);
      if(instrumental && lyrics.length>12000) return response({error:"Lyrics field is too long."},400,headers);
      const active=await env.DB.prepare("SELECT id,title FROM jobs WHERE id LIKE 'test-%' AND status IN ('approved','processing') LIMIT 1").first();
      if(active) return response({error:"A private test song is already queued or processing: "+active.title,job_id:active.id},409,headers);
      const id="test-"+crypto.randomUUID(), token=randomToken(), tokenHash=await sha256(token);
      const now=new Date().toISOString();
      await env.DB.prepare(`INSERT INTO jobs
        (id,owner_token_hash,ip_hash,title,idea,genre,mood,vocal,duration,bpm,lyrics,lyrics_language,lyrics_approved,status,created_at,updated_at,approved_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1,'approved',?,?,?)`)
        .bind(id,tokenHash,"private-test",title,String(body.idea||"").slice(0,1500),
          String(body.genre||"Pop").slice(0,80),String(body.mood||"Energetic").slice(0,80),vocal,
          normalizeDuration(body.duration),Math.max(50,Math.min(220,Number(body.bpm)||120)),
          lyrics,String(body.lyrics_language||"English").slice(0,30),now,now,now).run();
      return response({job_id:id,title,status:"approved",message:"Private test song added to the production queue. It does not use the public daily request allowance."},201,headers);
    }
    if(path==="/internal/renames/next" && request.method==="GET") {
      if(!internal(request,env))return response({error:"Unauthorized worker."},401,headers);
      await ensureNovaAuthTables(env);
      const row=await env.DB.prepare("SELECT * FROM nova_rename_queue WHERE status='pending' OR (status='processing' AND julianday(updated_at)<julianday('now','-30 minutes')) ORDER BY created_at ASC LIMIT 1").first();
      if(!row)return response({rename:null},200,headers);
      const now=new Date().toISOString();
      const claimed=await env.DB.prepare("UPDATE nova_rename_queue SET status='processing',error=NULL,updated_at=? WHERE id=? AND (status='pending' OR (status='processing' AND julianday(updated_at)<julianday('now','-30 minutes')))").bind(now,row.id).run();
      if(!claimed.meta?.changes)return response({rename:null},200,headers);
      return response({rename:{id:row.id,job_id:row.job_id,title:row.title,audio_key:row.audio_key,old_filename:row.old_filename}},200,headers);
    }
    const renameCompleteMatch=path.match(/^\/internal\/renames\/([0-9a-f-]+)\/complete$/i);
    if(renameCompleteMatch && request.method==="POST") {
      if(!internal(request,env))return response({error:"Unauthorized worker."},401,headers);
      await ensureNovaAuthTables(env);
      const row=await env.DB.prepare("SELECT * FROM nova_rename_queue WHERE id=? AND status='processing'").bind(renameCompleteMatch[1]).first();
      if(!row)return response({error:"Rename request is not processing."},404,headers);
      let body;try{body=await request.json();}catch{return response({error:"Invalid JSON."},400,headers);}
      const now=new Date().toISOString();
      if(body.ok===true) {
        const filename=String(body.audio_filename||"").trim(),packageName=String(body.package_filename||"").trim();
        if(!validText(filename,180)||!filename.toLowerCase().endsWith(".mp3")||!validText(packageName,180)||!packageName.toLowerCase().endsWith(".json"))return response({error:"Verified MP3 and package filenames are required."},400,headers);
        const saved=await env.DB.prepare("UPDATE jobs SET title=?,audio_filename=?,updated_at=? WHERE id=? AND audio_key=?").bind(row.title,filename,now,row.job_id,row.audio_key).run();
        if(!saved.meta?.changes)return response({error:"The song record changed before rename completion; database was not updated."},409,headers);
        await env.DB.prepare("UPDATE nova_rename_queue SET status='completed',error=NULL,updated_at=? WHERE id=?").bind(now,row.id).run();
        return response({ok:true,status:"completed",title:row.title,audio_filename:filename,package_filename:packageName},200,headers);
      }
      const error=String(body.error||"Colab could not rename the Drive files.").slice(0,900);
      await env.DB.prepare("UPDATE nova_rename_queue SET status='failed',error=?,updated_at=? WHERE id=?").bind(error,now,row.id).run();
      return response({ok:true,status:"failed",error},200,headers);
    }
    if(path==="/internal/jobs/next" && request.method==="GET") {
      await ensureServerRoutingSchema(env);
      for (const sql of ["ALTER TABLE jobs ADD COLUMN worker_id TEXT", "ALTER TABLE jobs ADD COLUMN lease_expires_at TEXT"]) {
        try { await env.DB.prepare(sql).run(); } catch (e) { if (!String(e).toLowerCase().includes("duplicate column")) throw e; }
      }
      const workerId=String(url.searchParams.get("worker_id")||"").trim();
      if(!/^[A-Za-z0-9_-]{8,80}$/.test(workerId)) return response({error:"A valid worker_id is required."},400,headers);
      const workerServer=workerId.toLowerCase().includes("kaggle")?"kaggle":"colab";
      const job=await env.DB.prepare("SELECT * FROM jobs WHERE target_server=? AND (status='approved' OR (status='processing' AND (lease_expires_at IS NULL OR julianday(lease_expires_at)<julianday('now')))) ORDER BY created_at ASC LIMIT 1").bind(workerServer).first();
      if(!job) return response({job:null},200,headers);
      const now=new Date().toISOString(), lease=new Date(Date.now()+90*60*1000).toISOString();
      const claim=await env.DB.prepare("UPDATE jobs SET status='processing',worker_id=?,lease_expires_at=?,updated_at=?,started_at=COALESCE(started_at,?) WHERE id=? AND target_server=? AND (status='approved' OR (status='processing' AND (lease_expires_at IS NULL OR julianday(lease_expires_at)<julianday('now'))))").bind(workerId,lease,now,now,job.id,workerServer).run();
      if(!claim.meta?.changes) return response({job:null},200,headers);
      return response({job:{id:job.id,title:job.title,idea:job.idea,genre:job.genre,mood:job.mood,vocal:job.vocal,duration:job.duration,bpm:job.bpm,lyrics:job.lyrics,lyrics_language:job.lyrics_language}},200,headers);
    }
    const audioMatch=path.match(/^\/internal\/jobs\/([0-9a-f-]+)\/audio$/i);
    if(audioMatch && request.method==="PUT") {
      const id=audioMatch[1], job=await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(id).first();
      if(!job || job.status!=="processing") return response({error:"Job is not currently processing."},409,headers);
      let body;try{body=await request.json();}catch{return response({error:"Expected JSON metadata."},400,headers);}
      if(!body.worker_id || job.worker_id!==String(body.worker_id)) return response({error:"This job is leased to a different worker."},409,headers);
      const fileId=String(body.drive_file_id||"").trim();
      const filename=String(body.audio_filename||"").trim().slice(0,180);
      if(!/^[A-Za-z0-9_-]{10,}$/.test(fileId)) return response({error:"A valid Google Drive file ID is required."},400,headers);
      if(!validText(filename,180)||!filename.toLowerCase().endsWith(".mp3")) return response({error:"A valid MP3 filename is required."},400,headers);
      const now=new Date().toISOString();
      await env.DB.prepare("UPDATE jobs SET status='generated',audio_key=?,audio_filename=?,generated_at=?,updated_at=?,error=NULL,lease_expires_at=NULL,worker_id=NULL WHERE id=?")
        .bind(fileId,filename,now,now,id).run();
      return response({job_id:id,status:"generated",generated_at:now,audio_url:driveDownloadUrl(fileId)},200,headers);
    }
    const failMatch=path.match(/^\/internal\/jobs\/(test-[0-9a-f-]+|[0-9a-f-]+)\/fail$/i);
    if(failMatch && request.method==="POST") {
      let body={};try{body=await request.json();}catch{}
      const now=new Date().toISOString();
      const job=await env.DB.prepare("SELECT worker_id,status FROM jobs WHERE id=?").bind(failMatch[1]).first();
      if(!job || job.status!=="processing" || job.worker_id!==String(body.worker_id||"")) return response({error:"This job is not leased to this worker."},409,headers);
      await env.DB.prepare("UPDATE jobs SET status='failed',error=?,updated_at=?,lease_expires_at=NULL,worker_id=NULL WHERE id=? AND worker_id=?")
        .bind(String(body.error||"Generation failed").slice(0,1000),now,failMatch[1],String(body.worker_id)).run();
      return response({ok:true},200,headers);
    }
    if(path==="/internal/worker/status" && request.method==="POST") {
      let body={};try{body=await request.json();}catch{}
      const workerId=String(body.worker_id||"").trim(),server=workerId.toLowerCase().includes("kaggle")?"kaggle":"colab";
      const state=String(body.state||"unknown"),detail=String(body.detail||"").slice(0,500),now=new Date().toISOString();
      await env.DB.prepare("INSERT INTO worker_server_status (server,state,detail,worker_id,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(server) DO UPDATE SET state=excluded.state,detail=excluded.detail,worker_id=excluded.worker_id,updated_at=excluded.updated_at").bind(server,state,detail,workerId,now).run();
      return response({ok:true,server},200,headers);
    }
  }
  return response({error:"Not found"},404,headers);
}
export default { fetch: handle };
