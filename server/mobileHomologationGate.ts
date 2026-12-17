// Deliberately narrower than general homologation. No external deployment,
 // public App Link or production database can opt in accidentally.
export function mobileHomologationEnabled(env:NodeJS.ProcessEnv=process.env):boolean {
  if(!["test","development"].includes(env.NODE_ENV??"")||
    env.AXE_DEPLOYMENT_STAGE!=="homologation"||env.AXE_HOMOLOGATION_ENABLED!=="true"||
    env.AXE_MOBILE_HOMOLOGATION_ENABLED!=="true"||env.TRUST_PROXY==="true")return false;
  try {
    const db=new URL(env.DATABASE_URL??"");
    return db.protocol==="mysql:"&&db.hostname==="127.0.0.1"&&
      db.pathname==="/dispatch_mobile_auth_ci"&&db.username==="mobile_auth_ci"&&
      !db.search&&!db.hash;
  }catch{return false;}
}
export function mobileHomologationLoopback(address:string|undefined,host:string|undefined,headers:Record<string,unknown>):boolean {
  return ["127.0.0.1","::ffff:127.0.0.1","::1"].includes(address??"")&&
    /^127\.0\.0\.1(?::\d{1,5})?$/.test(host??"")&&
    !Object.keys(headers).some(k=>k.toLowerCase()==="forwarded"||k.toLowerCase().startsWith("x-forwarded-"));
}
