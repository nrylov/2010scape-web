import type { SQL } from "bun";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { ArchiveSite } from "./archive";
import type { ForumActor } from "./forum";
import { escape } from "./forum/view";
import { sqlTransaction } from "./sql-transactions";

export interface AccountAuthDependencies {
  sql: SQL; archive?: ArchiveSite; gameAuthUrl?: string; gameAuthToken?: string;
  siteOrigin?: string; headers?: HeadersInit;
  /** Tests may inject a transport; production uses fetch. */
  fetch?: typeof fetch;
}
const SESSION="scape_account", FORM="scape_account_form", LIFETIME=7*24*60*60*1000;
const random=()=>randomBytes(32).toString("hex");
const digest=(value:string)=>createHash("sha256").update(value).digest("hex");
const equal=(a:string,b:string)=>{const left=Buffer.from(a),right=Buffer.from(b);return left.length===right.length&&left.length>0&&timingSafeEqual(left,right);};
const safeReturn=(value:string|null)=>value?.startsWith("/")&&!value.startsWith("//")&&!/[\\\r\n\x00]/.test(value)?value:"/forums";
function cookie(req:Request,name:string){return req.headers.get("cookie")?.split(";").map(p=>p.trim()).find(p=>p.startsWith(name+"="))?.slice(name.length+1)??"";}
class AuthError extends Error {constructor(message:string,readonly status=400){super(message);}}

/** Private game-service bridge. Only token hashes and account identifiers enter the web database. */
export async function createAccountAuth(deps:AccountAuthDependencies){
  await sqlTransaction(deps.sql,async tx=>{
    if(deps.sql.options.adapter==="postgres")await tx`SELECT pg_advisory_xact_lock(2010625)`;
    await tx`CREATE TABLE IF NOT EXISTS account_sessions (token_hash TEXT PRIMARY KEY,account_id TEXT NOT NULL,name TEXT NOT NULL,csrf TEXT NOT NULL,expires_at BIGINT NOT NULL)`;
    await tx`CREATE INDEX IF NOT EXISTS account_sessions_expiry ON account_sessions(expires_at)`;
    await tx`CREATE TABLE IF NOT EXISTS account_auth_limits (id TEXT PRIMARY KEY,attempts INTEGER NOT NULL,expires_at BIGINT NOT NULL)`;
  });
  const headers=new Headers(deps.headers);
  headers.set("Content-Type","text/html; charset=utf-8"); headers.set("Cache-Control","no-store"); headers.set("X-Content-Type-Options","nosniff"); headers.set("Referrer-Policy","same-origin");
  if(!headers.has("Content-Security-Policy"))headers.set("Content-Security-Policy","default-src 'none'; img-src 'self' https:; style-src 'self' 'unsafe-inline'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  const cookieHeader=(req:Request,name:string,value:string,age:number)=>`${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${(deps.siteOrigin??req.url).startsWith("https:")?"; Secure":""}`;
  async function authenticate(req:Request):Promise<ForumActor|undefined>{
    const token=cookie(req,SESSION); if(!/^[a-f0-9]{64}$/.test(token))return;
    const rows=await deps.sql`SELECT account_id,name,csrf FROM account_sessions WHERE token_hash=${digest(token)} AND expires_at>${Date.now()}`;
    const row=rows[0]; return row?{id:String(row.account_id),name:String(row.name),csrf:String(row.csrf),role:"member"}:undefined;
  }
  async function rate(key:string,limit:number){
    const now=Date.now(),expiry=now+15*60*1000;
    const rows=await deps.sql`INSERT INTO account_auth_limits(id,attempts,expires_at) VALUES(${key},1,${expiry}) ON CONFLICT(id) DO UPDATE SET attempts=CASE WHEN account_auth_limits.expires_at<${now} THEN 1 ELSE account_auth_limits.attempts+1 END,expires_at=CASE WHEN account_auth_limits.expires_at<${now} THEN ${expiry} ELSE account_auth_limits.expires_at END RETURNING attempts`;
    if(Number(rows[0].attempts)>limit)throw new AuthError("Too many attempts. Please try again in 15 minutes.",429);
  }
  async function render(title:string,body:string){
    const template=await deps.archive?.template("secure.runescape.com","m=weblogin/loginform20bd.html");
    if(!template)return `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><link rel="stylesheet" href="/forum.css"></head><body class="forum-app"><main><h1>${escape(title)}</h1>${body}</main></body></html>`;
    return new HTMLRewriter().on("title",{element(e){e.setInnerContent(escape(title),{html:true});}}).on("h1.plaque",{element(e){e.setInnerContent(escape(title),{html:true});}}).on("#login_panel",{element(e){e.setInnerContent(body,{html:true});}}).on(".buttons",{element(e){e.setInnerContent('<p><a href="/account/login">Log in</a> · <a href="/account/register">Create a game account</a> · <a href="/forums">Forums</a></p>',{html:true});}}).on("#warning",{element(e){e.setInnerContent('<p>Use your 2010scape game account. Your password is checked by the game server.</p>',{html:true});}}).on("head",{element(e){e.append('<link rel="stylesheet" href="/forum.css">',{html:true});}}).on("body",{element(e){e.setAttribute("class",(e.getAttribute("class")??"")+" forum-account-page");}}).transform(new Response(template)).text();
  }
  const fields=(csrf:string,returnTo:string)=>`<input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="returnTo" value="${escape(returnTo)}">`;
  async function handle(req:Request,ip="local"):Promise<Response|undefined>{
    const url=new URL(req.url),path=url.pathname.replace(/\/$/,""); if(path!=="/account"&&!path.startsWith("/account/"))return;
    const responseHeaders=new Headers(headers),head=req.method==="HEAD";
    const page=async(title:string,body:string,status=200)=>new Response(head?null:await render(title,body),{status,headers:responseHeaders});
    const redirect=(to:string)=>{responseHeaders.set("Location",to);return new Response(null,{status:303,headers:responseHeaders});};
    try{
      if(!["GET","HEAD","POST"].includes(req.method)){responseHeaders.set("Allow","GET, HEAD, POST");return new Response(null,{status:405,headers:responseHeaders});}
      if(!["/account","/account/login","/account/register","/account/logout"].includes(path))throw new AuthError("Account page not found.",404);
      const actor=await authenticate(req);
      if(req.method==="POST"){
        if(req.headers.get("origin")!==(deps.siteOrigin??url.origin))throw new AuthError("Invalid request origin.",403);
        if(!/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers.get("content-type")??""))throw new AuthError("Submit the account form.",415);
        const reader=req.body?.getReader();if(!reader)throw new AuthError("Missing form data.");
        const chunks:Uint8Array[]=[];let size=0;
        try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>4096){await reader.cancel();throw new AuthError("Form too large.",413);}chunks.push(value);}}finally{reader.releaseLock();}
        const data=new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
        const csrf=path==="/account/logout"?actor?.csrf:cookie(req,FORM);
        if(!csrf||!equal(data.get("csrf")??"",csrf))throw new AuthError("Your form has expired. Reload the page and try again.",403);
        if(path==="/account/logout"){
          await deps.sql`DELETE FROM account_sessions WHERE token_hash=${digest(cookie(req,SESSION))}`;
          responseHeaders.append("Set-Cookie",cookieHeader(req,SESSION,"",0));return redirect("/account/login");
        }
        if(path==="/account")throw new AuthError("Account action not found.",404);
        await rate(`ip:${digest(ip)}`,30);
        const username=(data.get("username")??"").trim().replace(/ +/g," "),password=data.get("password")??"";
        await rate(`name:${digest(username.toLowerCase())}`,10);
        if(!/^[a-zA-Z0-9 ]{1,12}$/.test(username)||!/[a-zA-Z0-9]/.test(username)||! /^[\x20-\x7e]{1,20}$/.test(password))throw new AuthError("Use a 1–12 character game name (letters, numbers and spaces) and a 1–20 character password.");
        if(path==="/account/register"&&password!==data.get("confirmation"))throw new AuthError("The passwords do not match.");
        if(!deps.gameAuthUrl||!deps.gameAuthToken)throw new AuthError("Game account sign-in is not configured yet.",503);
        let upstream:Response;
        try{upstream=await (deps.fetch??fetch)(`${deps.gameAuthUrl.replace(/\/$/,"")}/internal/accounts/${path.endsWith("register")?"register":"login"}`,{method:"POST",headers:{Authorization:`Bearer ${deps.gameAuthToken}`,"Content-Type":"application/json"},body:JSON.stringify({username,password}),signal:AbortSignal.timeout(8000),redirect:"error"});}catch{throw new AuthError("The game account service is temporarily unavailable.",503);}
        if(!upstream.ok){const status=[400,401,409,429].includes(upstream.status)?upstream.status:503;throw new AuthError(status===401?"The game name or password is incorrect.":status===409?"That game name is already registered.":status===400?"The game account details are invalid.":"The game account service is temporarily unavailable.",status);}
        let identity:{name?:unknown;accountId?:unknown};try{identity=await upstream.json();}catch{throw new AuthError("The game account service returned an invalid response.",503);}
        if(typeof identity.name!=="string"||typeof identity.accountId!=="string"||!identity.accountId||identity.accountId.length>128||! /^[a-zA-Z0-9 ]{1,12}$/.test(identity.name))throw new AuthError("The game account service returned an invalid response.",503);
        const token=random(),now=Date.now();
        await sqlTransaction(deps.sql,async tx=>{
          await tx`DELETE FROM account_sessions WHERE expires_at<${now} OR token_hash=${digest(cookie(req,SESSION))}`;
          await tx`DELETE FROM account_auth_limits WHERE expires_at<${now}`;
          await tx`INSERT INTO account_sessions(token_hash,account_id,name,csrf,expires_at) VALUES(${digest(token)},${identity.accountId as string},${identity.name as string},${random()},${now+LIFETIME})`;
        });
        responseHeaders.append("Set-Cookie",cookieHeader(req,SESSION,token,LIFETIME/1000));responseHeaders.append("Set-Cookie",cookieHeader(req,FORM,"",0));
        return redirect(safeReturn(data.get("returnTo")));
      }
      if(path==="/account"||path==="/account/logout"){
        if(!actor)return redirect("/account/login");
        return page("Your 2010scape Account",`<div class="forum-account-content"><p>Signed in as <strong>${escape(actor.name)}</strong>.</p><p>This is your shared game and website account.</p><p><a href="/forums">Visit the forums</a></p><form method="post" action="/account/logout">${fields(actor.csrf,"/forums")}<button type="submit">Log out of the website</button></form></div>`);
      }
      const token=random(),register=path.endsWith("register"),returnTo=safeReturn(url.searchParams.get("returnTo"));
      responseHeaders.append("Set-Cookie",cookieHeader(req,FORM,token,3600));
      return page(register?"Create a 2010scape Account":"Log in to 2010scape",`<form class="forum-account-content" method="post" action="${path}">${fields(token,returnTo)}<p>Use the same account in the game and on the website.</p><p><label for="username">Game name</label><br><input id="username" name="username" maxlength="12" autocomplete="username" required></p><p><label for="password">Password</label><br><input id="password" name="password" type="password" maxlength="20" autocomplete="${register?"new-password":"current-password"}" required></p>${register?'<p><label for="confirmation">Confirm password</label><br><input id="confirmation" name="confirmation" type="password" maxlength="20" autocomplete="new-password" required></p>':""}<button type="submit">${register?"Create account":"Log in"}</button></form>`);
    }catch(error){if(!(error instanceof AuthError))throw error;return page("Account message",`<div class="forum-account-content"><p role="alert">${escape(error.message)}</p><p><a href="${path==="/account/register"?"/account/register":"/account/login"}">Try again</a></p></div>`,error.status);}
  }
  return {handle,authenticate};
}
