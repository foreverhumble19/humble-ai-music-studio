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
      if(job.status!=="generated" || !job.audio_key) return response({error:"Audio is not ready yet.",status:job.status},409,headers);
      const object=await env.AUDIO_BUCKET.get(job.audio_key);
      if(!object) return response({error:"Audio file is temporarily unavailable."},404,headers);
      return new Response(object.body,{headers:{...headers,"content-type":"audio/mpeg","content-length":String(object.size),
        "content-disposition":`attachment; filename="${job.audio_filename||"song.mp3"}"`,"cache-control":"private, no-store"}});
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
        OR (status='processing' AND updated_at < datetime('now','-90 minutes'))
        ORDER BY created_at ASC LIMIT 1`).first();
      if(!job) return response({job:null},200,headers);
      const now=new Date().toISOString();
      const claim=await env.DB.prepare("UPDATE jobs SET status='processing',updated_at=?,started_at=? WHERE id=? AND (status='approved' OR (status='processing' AND updated_at < datetime('now','-90 minutes')))").bind(now,now,job.id).run();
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
      const key=`songs/${id}.mp3`;
      await env.AUDIO_BUCKET.put(key,request.body,{httpMetadata:{contentType:"audio/mpeg"}});
      const now=new Date().toISOString();
      await env.DB.prepare("UPDATE jobs SET status='generated',audio_key=?,audio_filename=?,generated_at=?,updated_at=?,error=NULL WHERE id=?")
        .bind(key,`${job.title.replace(/[^a-z0-9_-]+/gi,"_")}.mp3`,now,now,id).run();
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
