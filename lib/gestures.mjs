import {check,spring} from './device.mjs'
import {dismissCard} from './switcher.mjs'
import {setTimeout as sleep} from 'node:timers/promises'
import {describe} from './intent.mjs'

// Use a bounded touch path instead of waiting for XCTest's element swipe
// to find a hittable element and settle on a page with continuous animation.
export function swipe(d,direction){
  const {width:w,height:h}=d.size
  const [dx,dy]={up:[0,-1],down:[0,1],left:[-1,0],right:[1,0]}[direction]
  const move=(distance,duration)=>({type:'pointerMove',origin:'viewport',duration,
    x:Math.round(w*(.5+distance*dx)),y:Math.round(h*(.5+distance*dy))})
  return d.cmd('/actions',{actions:[{type:'pointer',id:'finger',parameters:{pointerType:'touch'},actions:[
    move(-.26,0),{type:'pointerDown',button:0},move(.23,255),move(.26,75),
    {type:'pause',duration:60},{type:'pointerUp',button:0}
  ]}]})
}

export async function gesture(d,name){
  const {width:w,height:h}=d.size
  const paths={
    back:[0,.5,.83,.5],controlCenter:[.91,0,.91,.58],notifications:[.21,0,.21,.59],
    spotlight:[.5,.31,.5,.74],previousApp:[.17,.996,.89,.996],nextApp:[.87,.996,.1,.996]
  }
  if(Object.hasOwn(paths,name)){
    const [x,y,X,Y]=paths[name]
    const move=(x,y,duration)=>({type:'pointerMove',origin:'viewport',duration,x:Math.round(w*x),y:Math.round(h*y)})
    return d.cmd('/actions',{actions:[{type:'pointer',id:'finger',parameters:{pointerType:'touch'},actions:[
      move(x,y,0),{type:'pointerDown',button:0},move(X,Y,280),{type:'pointerUp',button:0}
    ]}]})
  }
  if(name==='hideKeyboard'||name==='twoFingerTap')return d.mobile(name)
  const zoom=name==='zoomIn'
  check(zoom||name==='zoomOut','Unknown gesture.')
  return d.mobile('pinch',{scale:zoom?2:0.5,velocity:zoom?1.5:-1.5})
}

export function restricted(bundle){
  return !bundle||bundle===spring||/appleaccount|appleid|preferences\.accounts|setupassistant|webDriverAgent|\.xctrunner$|springboard|backboardd|lockscreen|inCallService/i.test(bundle)
}
export async function closeApp(d,a,{signal,phase,review,before,rawRPC,confirmation}){
  const bundleId=a.app==='@current'?before.app:await d.resolve(a.app)
  check(!restricted(bundleId),'Choose a regular iPhone app to close.')
  const alreadyOpen=before.app===spring&&before.nodes.some(n=>n.type==='AppSwitcher'||/app ?switcher/i.test(n.label||''))
  const dataLoss=rawRPC&&before.app===bundleId&&before.nodes.some(n=>/\b(unsaved changes|discard (?:your )?(?:changes|draft)|stop recording|end call|cannot be recovered)\b/i.test(n.label||''))
  if(confirmation||dataLoss)await review({destination:bundleId,nearby:dataLoss?'Possible loss of unsaved work or active call':undefined})
  signal.throwIfAborted()
  const outcome=await dismissCard(d,bundleId,{signal,phase,alreadyOpen})
  return {action:describe(a),app:bundleId,...outcome}
}

export async function rotate(d,name,signal){
  const requested=name.toUpperCase()
  const aligned=({width,height})=>name==='landscape'?width>height:height>width
  signal.throwIfAborted()
  const prior=await d.cmd('/orientation')
  signal.throwIfAborted()
  if(prior!==requested)await d.cmd('/orientation',{orientation:requested})
  for(let i=0;i<6;i++){
    await sleep(150,undefined,{signal})
    const rect=await d.refreshSize()
    if(aligned(rect)&&await d.cmd('/orientation')===requested)
      return {action:name==='landscape'?'Landscape':'Portrait',verified:true,detail:'Orientation verified',app:await d.active()}
  }
  return {action:'Rotate',verified:false,detail:'This screen did not rotate. Check orientation lock and app support.'}
}
