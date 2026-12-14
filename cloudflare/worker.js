const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

function response(data, status=200, headers={}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } });
}
function cors(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = env.HUMBLE_SITE_ORIGIN || "https://foreverhumble19.github.io";
  if (origin && origin !== allowed) return null;
  return {
    "access-control-allow-origin": origin || allowed,
    "access-control-allow-methods": "GET,POST,PUT,OPTIONS",
    "access-control-allow-headers": "Content-Type,Authorization,X-Worker-Token",
    "access-control-max-age": "86400",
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
async function ownerJob(request, env, id) {
  const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i,"");
  if (!token) return null;
  const hash = await sha256(token);
  return env.DB.prepare("SELECT * FROM jobs WHERE id=? AND owner_token_hash=?").bind(id,hash).first();
}
function validText(v,max) { return typeof v==="string" && v.trim().length>0 && v.trim().length<=max; }
function internal(request,env) {
  return !!env.WORKER_TOKEN && request.headers.get("X-Worker-Token")===env.WORKER_TOKEN;
}
function b64url(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g,"").replace(/\\+/g,"-").replace(/\\//g,"_");
}
let googleTokenCache = null;
async function googleAccessToken(env) {
  if (googleTokenCache && googleTokenCache.expires > Date.now()+60000) return googleTokenCache.token;
  if (!env.GOOGLE_SERVICE_ACCOUNT_JSON) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON secret is not configured.");
  const account = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  const now = Math.floor(Date.now()/1000);
  const header = b64url(JSON.stringify({alg:"RS256",typ:"JWT"}));
  const claim = b64url(JSON.stringify({iss:account.client_email,scope:"https://www.googleapis.com/auth/drive",aud:"https://oauth2.googleapis.com/token",iat:now,exp:now+3600}));
  const unsigned = header+"."+claim;
  const pem = account.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\\s/g,"");
  const binary = Uint8Array.from(atob(pem), c=>c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8",binary,{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key,new TextEncoder().encode(unsigned));
  const assertion = unsigned+"."+b64url(new Uint8Array(signature));
  const form = new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion});
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:form});
  if (!tokenResponse.ok) throw new Error("Google token exchange failed: HTTP "+tokenResponse.status);
  const tokenData = await tokenResponse.json();
  googleTokenCache = {token:tokenData.access_token,expires:Date.now()+Number(tokenData.expires_in||3600)*1000};
  return googleTokenCache.token;
}
async function driveUpload(env, id, filename, body) {
  if (!env.DRIVE_FOLDER_ID) throw new Error("DRIVE_FOLDER_ID variable is not configured.");
  const token = await googleAccessToken(env);
  const file = new File([body],filename,{type:"audio/mpeg"});
  const form = new FormData();
  form.append("metadata",new Blob([JSON.stringify({name:filename,mimeType:"audio/mpeg",parents:[env.DRIVE_FOLDER_ID]})],{type:"application/json"}));
  form.append("file",file);
  const result = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size,mimeType",{method:"POST",headers:{Authorization:"Bearer "+token},body:form});
  if (!result.ok) throw new Error("Google Drive upload failed: HTTP "+result.status+" "+(await result.text()).slice(0,500));
  return await result.json();
}
async function driveDownload(env, fileId) {
  const token = await googleAccessToken(env);
  const result = await fetch("https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(fileId)+"?alt=media",{headers:{Authorization:"Bearer "+token}});
  if (!result.ok) throw new Error("Google Drive download failed: HTTP "+result.status);
  return result;
}
async function handle(request,env) {
  const headers=cors(request,env);
  if(!headers) return response({error:"Origin not allowed"},403);
  if(request.method==="OPTIONS") return new Response(null,{status:204,headers});
  const url=new URL(request.url), path=url.pathname;
  if(path==="/api/health" && request.method==="GET") return response({ok:true,service:"Humble Music Queue API"},200,headers);

  if(path==="/api/jobs" && request.method==="POST") {
    let body; try { body=await request.json(); } catch { return response({error:"Invalid JSON"},400,headers); }
    const title=String(body.title||"").trim(), lyrics=String(body.lyrics||"").trim();
    if(!validText(title,80)) return response({error:"Song title is required (max 80 characters)."},400,headers);
    const instrumental=String(body.vocal||"").toLowerCase()==="instrumental";
    if(!instrumental && !validText(lyrics,12000)) return response({error:"Lyrics are required before submitting for approval."},400,headers);
    if(instrumental && lyrics.length>12000) return response({error:"Lyrics field is too long."},400,headers);
    const ip=request.headers.get("CF-Connecting-IP")||"unknown", ipHash=await sha256(ip);
    const count=await env.DB.prepare("SELECT COUNT(*) AS n FROM jobs WHERE ip_hash=? AND created_at >= datetime('now','-1 day')").bind(ipHash).first();
    if((count?.n||0)>=5) return response({error:"Daily request limit reached. Please try again tomorrow."},429,headers);
    const id=crypto.randomUUID(), token=randomToken(), tokenHash=await sha256(token);
    const now=new Date().toISOString();
    await env.DB.prepare(`INSERT INTO jobs
      (id,owner_token_hash,ip_hash,title,idea,genre,mood,vocal,duration,bpm,lyrics,lyrics_language,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(id,tokenHash,ipHash,title,String(body.idea||"").slice(0,1500),String(body.genre||"Pop").slice(0,80),
        String(body.mood||"Emotional").slice(0,80),String(body.vocal||"Female").slice(0,40),
        String(body.duration||"Standard").slice(0,20),Math.max(50,Math.min(220,Number(body.bpm)||120)),
        lyrics,String(body.lyrics_language||"English").slice(0,30),"awaiting_approval",now,now).run();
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
      if(job.status!=="generated" || !job.drive_file_id) return response({error:"Audio is not ready yet.",status:job.status},409,headers);
      try {
        const file = await driveDownload(env,job.drive_file_id);
        return new Response(file.body,{headers:{...headers,"content-type":"audio/mpeg",
          "content-disposition":`attachment; filename="${job.audio_filename||"song.mp3"}"`,"cache-control":"private, no-store"}});
      } catch (error) {
        return response({error:"Audio file is temporarily unavailable.",detail:String(error.message||error)},502,headers);
      }
    }
    if(request.method==="GET") {
      return response({job_id:id,title:job.title,status:job.status,lyrics_approved:!!job.lyrics_approved,
        created_at:job.created_at,updated_at:job.updated_at,generated_at:job.generated_at,
        error:job.status==="failed"?job.error:null},200,headers);
    }
  }

  if(path.startsWith("/internal/")) {
    if(!internal(request,env)) return response({error:"Unauthorized worker"},401,headers);
    if(path==="/internal/jobs/next" && request.method==="GET") {
      const job=await env.DB.prepare(`SELECT * FROM jobs WHERE status='approved'
        OR (status='processing' AND julianday(updated_at) < julianday('now','-90 minutes'))
        ORDER BY created_at ASC LIMIT 1`).first();
      if(!job) return response({job:null},200,headers);
      const now=new Date().toISOString();
      const claim=await env.DB.prepare("UPDATE jobs SET status='processing',updated_at=?,started_at=? WHERE id=? AND (status='approved' OR (status='processing' AND julianday(updated_at) < julianday('now','-90 minutes')))").bind(now,now,job.id).run();
      if(!claim.meta?.changes) return response({job:null},200,headers);
      return response({job:{id:job.id,title:job.title,idea:job.idea,genre:job.genre,mood:job.mood,vocal:job.vocal,
        duration:job.duration,bpm:job.bpm,lyrics:job.lyrics,lyrics_language:job.lyrics_language}},200,headers);
    }
    const audioMatch=path.match(/^\/internal\/jobs\/([0-9a-f-]+)\/audio$/i);
    if(audioMatch && request.method==="PUT") {
      const id=audioMatch[1], job=await env.DB.prepare("SELECT * FROM jobs WHERE id=?").bind(id).first();
      if(!job || job.status!=="processing") return response({error:"Job is not currently processing."},409,headers);
      const type=request.headers.get("Content-Type")||"";
      if(!type.includes("audio/mpeg")) return response({error:"Expected audio/mpeg."},415,headers);
      const length = Number(request.headers.get("Content-Length")||0);
      if (length > 50*1024*1024) return response({error:"MP3 exceeds the 50 MB upload limit."},413,headers);
      const filename = `${job.title.replace(/[^a-z0-9_-]+/gi,"_")}.mp3`;
      const bytes = await request.arrayBuffer();
      if (!bytes.byteLength) return response({error:"Empty audio upload."},400,headers);
      if (bytes.byteLength > 50*1024*1024) return response({error:"MP3 exceeds the 50 MB upload limit."},413,headers);
      const driveFile = await driveUpload(env,id,filename,bytes);
      const now=new Date().toISOString();
      await env.DB.prepare("UPDATE jobs SET status='generated',drive_file_id=?,audio_filename=?,generated_at=?,updated_at=?,error=NULL WHERE id=?")
        .bind(driveFile.id,filename,now,now,id).run();
      return response({job_id:id,status:"generated",generated_at:now},200,headers);
    }
    const failMatch=path.match(/^\/internal\/jobs\/([0-9a-f-]+)\/fail$/i);
    if(failMatch && request.method==="POST") {
      let body={};try{body=await request.json();}catch{}
      const now=new Date().toISOString();
      await env.DB.prepare("UPDATE jobs SET status='failed',error=?,updated_at=? WHERE id=?")
        .bind(String(body.error||"Generation failed").slice(0,1000),now,failMatch[1]).run();
      return response({ok:true},200,headers);
    }
    if(path==="/internal/worker/status" && request.method==="POST") {
      let body={};try{body=await request.json();}catch{}
      await env.DB.prepare("INSERT INTO worker_status (id,state,detail,updated_at) VALUES (1,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,detail=excluded.detail,updated_at=excluded.updated_at")
        .bind(String(body.state||"unknown"),String(body.detail||"").slice(0,500),new Date().toISOString()).run();
      return response({ok:true},200,headers);
    }
  }
  return response({error:"Not found"},404,headers);
}
export default { fetch: handle };
