// Server-side privacy and network boundary; independent of frontend validation.
const eventTypes=new Set(["CommitCommentEvent","CreateEvent","DeleteEvent","ForkEvent","GollumEvent","IssueCommentEvent","IssuesEvent","MemberEvent","PublicEvent","PullRequestEvent","PullRequestReviewEvent","PullRequestReviewCommentEvent","PullRequestReviewThreadEvent","PushEvent","ReleaseEvent","SponsorshipEvent","WatchEvent","OtherEvent"]);
const keys=["noteCharacterCount","quickLinkCount","publicActivityCount","publicActivityTypes","online","systemRuntime","systemSignalCount"];
const bounded=(x,max)=>Number.isSafeInteger(x)&&x>=0&&x<=max;
export function validateInsightInput(input){
  if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).length!==keys.length||keys.some(key=>!Object.hasOwn(input,key)))throw Error("Invalid aggregate input.");
  const {noteCharacterCount,quickLinkCount,publicActivityCount,publicActivityTypes,online,systemRuntime,systemSignalCount}=input;
  if(!bounded(noteCharacterCount,1000000)||!bounded(quickLinkCount,10000)||!bounded(publicActivityCount,1000)||!bounded(systemSignalCount,4)||!(online===null||typeof online==="boolean")||![null,"browser","local-bridge","demo"].includes(systemRuntime))throw Error("Invalid aggregate input.");
  if(!publicActivityTypes||typeof publicActivityTypes!=="object"||Array.isArray(publicActivityTypes))throw Error("Invalid activity counts.");
  const entries=Object.entries(publicActivityTypes);
  if(entries.some(([name,count])=>!eventTypes.has(name)||!bounded(count,1000))||entries.reduce((sum,[,count])=>sum+count,0)!==publicActivityCount)throw Error("Invalid activity counts.");
  return {noteCharacterCount,quickLinkCount,publicActivityCount,publicActivityTypes:Object.fromEntries(entries),online,systemRuntime,systemSignalCount};
}
export function localRequestAllowed(req,port){
  const host=req.headers.host;
  return ["localhost:"+port,"127.0.0.1:"+port].includes(host);
}
export function localInsightAllowed(req,port){
  return localRequestAllowed(req,port)&&req.headers.origin==="http://"+req.headers.host&&(!req.headers["sec-fetch-site"]||req.headers["sec-fetch-site"]==="same-origin")&&/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"]??"");
}
export function insightRequestStatus(req,port,hosted){
  if(hosted)return 503;
  if(req.method!=="POST")return 405;
  return localInsightAllowed(req,port)?200:403;
}
export function validateInsightOutput(value){
  const str=x=>typeof x==="string"&&x.length<=2000;
  if(!value||typeof value!=="object"||!str(value.summary)||!str(value.boundary)||!Array.isArray(value.patterns)||value.patterns.length>3||!value.patterns.every(str)||!Array.isArray(value.suggestions)||value.suggestions.length>3||!value.suggestions.every(s=>s&&str(s.title)&&str(s.action)&&str(s.why)))throw Error("AI insight service returned an invalid result.");
  return {summary:value.summary,patterns:value.patterns,suggestions:value.suggestions.map(({title,action,why})=>({title,action,why})),boundary:value.boundary,model:"gpt-5-mini"};
}
