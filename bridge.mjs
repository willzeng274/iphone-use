import {createServer} from 'node:http'
import {createInterface} from 'node:readline'
import {randomBytes,timingSafeEqual} from 'node:crypto'
import {mkdirSync,chmodSync,writeFileSync,unlinkSync} from 'node:fs'
import {homedir} from 'node:os'
import {Device,Problem,check} from './lib/device.mjs'
import {Preview} from './lib/preview.mjs'
import {Control} from './lib/control.mjs'
import {Session} from './lib/session.mjs'
import {model,serviceTier,closePlanner,warmPlanner,timing} from './lib/codex.mjs'

process.umask(0o077)
const runtime=homedir()+'/Library/Application Support/iPhone Use'
mkdirSync(runtime+'/.local',{recursive:true,mode:0o700})
chmodSync(runtime,0o700)
process.chdir(runtime)
const d=new Device(),control=new Control(d,new Session(runtime+'/session.json'))
const token=randomBytes(32).toString('hex')
const send=obj=>{if(!closing&&!process.stdout.destroyed)process.stdout.write(JSON.stringify(obj)+'\n')}
let closing=false,owned=false,lastStatus='',monitoring=false
const server=createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store')
  const reply=(obj,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(obj))}
  const incoming=Buffer.from(req.headers.authorization||''),expected=Buffer.from('Bearer '+token)
  if(req.method!=='POST'||req.url!=='/rpc'||req.headers.host!=='127.0.0.1:4387'||req.headers.origin||
    incoming.length!==expected.length||!timingSafeEqual(incoming,expected))return reply({error:{message:'Forbidden'}},403)
  let id=null
  try{
    const chunks=[]
    let n=0
    for await(const part of req){n+=part.length;check(n<12288,'Too large.');chunks.push(part)}
    const body=JSON.parse(Buffer.concat(chunks))
    check(Number.isSafeInteger(body.id)&&typeof body.method==='string'&&body.method!=='Agent.voice','Bad method or id.')
    id=body.id
    const result=await control.run(body.method,body.params)
    if(body.method==='Device.status'){
      result.planner={model,requestedTier:serviceTier,...timing,lastRun:control.lastRun}
      result.preview=preview.status()
    }
    reply({id,result})
  }catch(e){reply({id,error:{message:e instanceof Problem?e.message:'Invalid request.'}},400)}
})
server.on('error',()=>{send({fatal:'Port 4387 in use. Quit other controllers.'});shutdown()})
server.listen(4387,'127.0.0.1',()=>{
  owned=true
  writeFileSync('token',token,{mode:0o600})
  send({model,serviceTier})
  warmPlanner(control.memory)
  heartbeat()
})
const preview=new Preview(control,(bytes,source)=>{
  if(closing||!bytes||d.locked||!d.sid||source==='stream'&&process.stdout.writableLength>300000)return false
  send({frame:bytes.toString('base64'),source})
  return true
})
control.afterAction=kind=>preview.afterAction(kind)
setInterval(()=>{if(owned&&!closing)preview.tick()},250)
async function heartbeat(){
  if(!owned||closing||monitoring||control.waiting||Date.now()<control.retry)return
  monitoring=true
  try{
    await control.serial(async()=>{
      await control.ready()
      if(!closing)preview.tick()
    })
  }catch{preview.reset()}
  finally{monitoring=false}
}
setInterval(heartbeat,1150)
setInterval(()=>{
  if(!owned||closing)return
  const status=control.status(true),key=JSON.stringify(status)
  if(key!==lastStatus){send({status});lastStatus=key}
},120)
const input=createInterface({input:process.stdin})
input.on('line',async line=>{
  let request
  try{
    request=JSON.parse(line)
    const {method,params,id}=request
    if(method==='Voice.discard'){control.discardPrefetch();control.drafts.discard();return}
    if(method==='Voice.preview'){
      control.prime(params.ticket)
      if(!control.review&&!d.locked&&d.sid)control.drafts.start(params.ticket,Buffer.from(params.wav,'base64'),text=>send({preview:params.ticket,text}))
      return
    }
    if(method==='Control.steer'){control.steer();return}
    if(method==='quit')return shutdown()
    if(method==='Session.clear'&&!control.busy)closePlanner()
    if(method==='Agent.voice')params.wav=Buffer.from(params.wav,'base64')
    const result=await control.run(method,params,true)
    if(result?.cleared){
      for(const key of Object.keys(timing))delete timing[key]
      warmPlanner(control.memory)
    }
    if(id)send({id,result})
  }catch(e){
    if(request?.id)send({id:request.id,error:e instanceof Problem?e.message:'Check the iPhone and try again.',partial:e.partial,stopped:e.stopped===true})
  }
})
async function shutdown(){
  if(closing)return
  closing=true
  control.stop()
  closePlanner()
  preview.close()
  server.close()
  if(owned)try{unlinkSync('token')}catch{}
  const killer=setTimeout(()=>{d.child?.kill('SIGKILL');process.exit()},3800)
  try{
    await Promise.race([control.tail,new Promise(resolve=>setTimeout(resolve,450))])
    await d.shutdown()
  }finally{
    clearTimeout(killer)
    process.exit()
  }
}
input.on('close',shutdown)
process.stdout.on('error',shutdown)
for(const s of ['SIGINT','SIGTERM','SIGHUP'])process.once(s,shutdown)
