import {test,expect} from "bun:test";
import {SQL} from "bun";
import {createAccountAuth} from "../src/account-auth";
const origin="http://localhost:3000";
const request=(path:string,body?:URLSearchParams,cookie="",extra:Record<string,string>={})=>new Request(origin+path,{method:body?"POST":"GET",headers:{cookie,...(body?{origin,"content-type":"application/x-www-form-urlencoded"}:{}),...extra},body:body?.toString()});
async function form(auth:Awaited<ReturnType<typeof createAccountAuth>>,path="/account/login"){
 const response=(await auth.handle(request(path)))!;const html=await response.text();return {cookie:response.headers.getSetCookie()[0]!.split(";")[0]!,csrf:/name="csrf" value="([^"]+)"/.exec(html)![1]!};
}
test("shared game account sessions, CSRF, token hashing, rotation, logout and safe redirects",async()=>{
 const sql=new SQL("sqlite://:memory:");let calls=0;
 const auth=await createAccountAuth({sql,gameAuthUrl:"http://game.internal",gameAuthToken:"private-token",fetch:(async(input,init)=>{
  calls++;expect(String(input)).toBe("http://game.internal/internal/accounts/login");expect(new Headers(init?.headers).get("authorization")).toBe("Bearer private-token");expect(JSON.parse(String(init?.body))).toEqual({username:"Alice",password:"secret"});return Response.json({name:"Alice",accountId:"game-alice",rights:2});
 }) as typeof fetch});
 const f=await form(auth);const data=new URLSearchParams({csrf:f.csrf,username:"Alice",password:"secret",returnTo:"//evil.test"});
 expect((await auth.handle(request("/account/login",data,f.cookie,{origin:"http://evil.test"})))!.status).toBe(403);
 expect((await auth.handle(request("/account/login",new URLSearchParams({...Object.fromEntries(data),csrf:"é".repeat(64)}),f.cookie)))!.status).toBe(403);
 const response=(await auth.handle(request("/account/login",data,f.cookie)))!;expect(response.status).toBe(303);expect(response.headers.get("location")).toBe("/forums");expect(calls).toBe(1);
 const session=response.headers.getSetCookie().find(c=>c.startsWith("scape_account="))!.split(";")[0]!;
 expect(session).toMatch(/^scape_account=[a-f0-9]{64}$/);expect(response.headers.get("set-cookie")).toContain("HttpOnly");
 const actor=(await auth.authenticate(request("/account",undefined,session)))!;expect(actor).toMatchObject({name:"Alice",id:"game-alice",role:"member"});
 const rows=await sql`SELECT * FROM account_sessions`;expect(rows).toHaveLength(1);expect(rows[0].token_hash).not.toBe(session.split("=")[1]);expect(JSON.stringify(rows)).not.toContain("secret");
 expect((await auth.handle(request("/account/logout",new URLSearchParams({csrf:"bad"}),session)))!.status).toBe(403);
 expect(await auth.authenticate(request("/account",undefined,session))).toBeDefined();
 expect((await auth.handle(request("/account/logout",new URLSearchParams({csrf:actor.csrf}),session)))!.status).toBe(303);
 expect(await auth.authenticate(request("/account",undefined,session))).toBeUndefined();await sql.close();
});
test("registration forwards only valid game-compatible credentials, errors and bounded attempts",async()=>{
 const sql=new SQL("sqlite://:memory:");let calls=0;
 const auth=await createAccountAuth({sql,gameAuthUrl:"http://game",gameAuthToken:"token",fetch:(async(input)=>{calls++;expect(String(input)).toEndWith("/internal/accounts/register");return Response.json({}, {status:409});}) as typeof fetch});
 const f=await form(auth,"/account/register");const data=new URLSearchParams({csrf:f.csrf,username:"Alice",password:"secret",confirmation:"different"});
 expect((await auth.handle(request("/account/register",data,f.cookie)))!.status).toBe(400);expect(calls).toBe(0);data.set("confirmation","secret");
 expect((await auth.handle(request("/account/register",data,f.cookie)))!.status).toBe(409);expect(calls).toBe(1);
 data.set("username","<script>");expect((await auth.handle(request("/account/register",data,f.cookie)))!.status).toBe(400);
 data.set("username","Alice");for(let i=0;i<8;i++)await auth.handle(request("/account/register",data,f.cookie));
 expect((await auth.handle(request("/account/register",data,f.cookie)))!.status).toBe(429);await sql.close();
});
test("unconfigured bridge, expiry, secure cookies and persistence across module reopen",async()=>{
 const sql=new SQL("sqlite://:memory:");const auth=await createAccountAuth({sql,siteOrigin:"https://scape.test"});
 const f=await form(auth);expect((await auth.handle(request("/account/login")))!.headers.get("set-cookie")).toContain("Secure");
 const data=new URLSearchParams({csrf:f.csrf,username:"Alice",password:"secret"});expect((await auth.handle(request("/account/login",data,f.cookie,{origin:"https://scape.test"})))!.status).toBe(503);
 expect((await auth.handle(request("/account")))!.status).toBe(303);
 const head=await auth.handle(new Request(origin+"/account/login",{method:"HEAD"}));expect(await head!.text()).toBe("");
 await sql`INSERT INTO account_sessions VALUES ('expired','alice','Alice','csrf',0)`;
 expect(await auth.authenticate(request("/account",undefined,"scape_account="+"a".repeat(64)))).toBeUndefined();
 const reopened=await createAccountAuth({sql});expect((await reopened.handle(request("/account/login")))!.status).toBe(200);await sql.close();
});
