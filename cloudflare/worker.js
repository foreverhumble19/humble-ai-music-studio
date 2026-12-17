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
function driveDownloadUrl(fileId) {
  return "https://drive.google.com/uc?export=download&id="+encodeURIComponent(fileId);
}
async function handle(request,env) {
  const headers=cors(request,env);
  if(!headers) return response({error:"Origin not allowed"},403);
  if(request.method==="OPTIONS") return new Response(null,{status:204,headers});
  const url=new URL(request.url), path=url.pathname;
  if(path==="/api/health" && request.method==="GET") return response({ok:true,service:"Humble Music Queue API"},200,headers);

  if(path==="/api/worker/status" && request.method==="GET") {
    const row=await env.DB.prepare("SELECT state,detail,updated_at FROM worker_status WHERE id=1").first();
    if(!row) return response({state:"offline",detail:"Colab worker has not connected yet."},200,headers);
    const age=Date.now()-new Date(row.updated_at).getTime();
    const staleAfter=row.state==="busy"?2*60*60*1000:120000;
    if(!Number.isFinite(age)||age>staleAfter) return response({state:"offline",detail:"No recent heartbeat from the Colab worker.",updated_at:row.updated_at},200,headers);
    return response(row,200,headers);
  }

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
      if(job.status!=="generated" || !job.audio_key) return response({error:"Audio is not ready yet.",status:job.status},409,headers);
      return Response.redirect(driveDownloadUrl(job.audio_key),302);
    }
    if(request.method==="GET") {
      const audioUrl=job.status==="generated"&&job.audio_key?driveDownloadUrl(job.audio_key):null;
      return response({job_id:id,title:job.title,status:job.status,lyrics_approved:!!job.lyrics_approved,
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
          String(body.duration||"Standard").slice(0,20),Math.max(50,Math.min(220,Number(body.bpm)||120)),
          lyrics,String(body.lyrics_language||"English").slice(0,30),now,now,now).run();
      return response({job_id:id,title,status:"approved",message:"Private test song added to the production queue. It does not use the public daily request allowance."},201,headers);
    }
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
      let body;try{body=await request.json();}catch{return response({error:"Expected JSON metadata."},400,headers);}
      const fileId=String(body.drive_file_id||"").trim();
      const filename=String(body.audio_filename||"").trim().slice(0,180);
      if(!/^[A-Za-z0-9_-]{10,}$/.test(fileId)) return response({error:"A valid Google Drive file ID is required."},400,headers);
      if(!validText(filename,180)||!filename.toLowerCase().endsWith(".mp3")) return response({error:"A valid MP3 filename is required."},400,headers);
      const now=new Date().toISOString();
      await env.DB.prepare("UPDATE jobs SET status='generated',audio_key=?,audio_filename=?,generated_at=?,updated_at=?,error=NULL WHERE id=?")
        .bind(fileId,filename,now,now,id).run();
      return response({job_id:id,status:"generated",generated_at:now,audio_url:driveDownloadUrl(fileId)},200,headers);
    }
    const failMatch=path.match(/^\/internal\/jobs\/(test-[0-9a-f-]+|[0-9a-f-]+)\/fail$/i);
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
