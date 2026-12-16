import {displayState,matchesReadout} from './display.mjs'
import {dispatchKeys,withShortAnimationWait} from './batch.mjs'
import {needsReview as reviewRPC,hits} from './review.mjs'
import {createHash} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import {check,spring} from './device.mjs'
import {isDismissButton,resolveControl,Missing,target,pointFor,iconsOnPage,iconMove,iconGrid,center} from './targets.mjs'
export {target} from './targets.mjs'
import {movePage,pageTargets} from './pages.mjs'
import {swipe,gesture,rotate,closeApp,restricted} from './gestures.mjs'
import {validate,describe,forbidden,opposite} from './intent.mjs'

const flag=v=>v===true||v===1||v==='1'||v==='true'
export function flatten(tree,all=false){
  const result=[]
  function walk(n,tab=false){
    if(!n||result.length>3500)return
    const type=n.type?.replace(/^XCUIElementType/,'')
    if(/SecureTextField|Password/i.test(type)){if(all||flag(n.isVisible))result.push({type:'SecureTextField'});return}
    const rect=n.rect
    if((all||flag(n.isVisible))&&rect?.width>0&&rect.height>0){
      const label=String(n.label||n.name||'').slice(0,300),value=String(n.value??'').slice(0,300)
      if(label||value||/Field|Button|Keyboard|Alert|Sheet|TextView|Switch/.test(type)){
        result.push({type,label,value,rect,tab,enabled:flag(n.isEnabled),focused:flag(n.isFocused)})
      }
    }
    for(const c of n.children||[])walk(c,tab||type==='TabBar')
  }
  walk(tree)
  return result
}
export async function unlocked(d){
  await d.connect()
  d.locked=await d.cmd('/appium/device/is_locked',{})
  check(d.locked===false,'Unlock your iPhone to continue.')
}
// The initial close scan only checks for data-loss warnings. Dismissal uses
// fresh visible SpringBoard scene identifiers and geometry in switcher.mjs.
export async function observe(d,all=false,preferGrid=false){
  const app=await d.active()
  // Per-element visibility queries on SpringBoard are slow. For icon layout
  // use on-screen rectangles only. Full snapshots and review stay unchanged.
  let nodes
  if(preferGrid&&app===spring&&!all){
    const layout=flatten(await d.tree(false),true)
    const blocked=layout.some(n=>['Alert','Sheet','Keyboard','SecureTextField','AppSwitcher','Menu'].includes(n.type))
    if(!blocked&&layout.some(n=>n.type==='PageIndicator')&&iconsOnPage({app,nodes:layout},d.size).length){
      nodes=layout.filter(n=>{
        if(!n.rect||!['Icon','PageIndicator','Button'].includes(n.type))return false
        const {x,y}=center(n)
        return x>=0&&x<d.size.width&&y>=0&&y<d.size.height
      })
    }
  }
  nodes??=flatten(await d.tree(!all),all)
  const fingerprint=createHash('sha256').update(JSON.stringify([app,nodes])).digest('hex')
  return {app,nodes,fingerprint}
}
// Check the destination of a gesture, not text in surrounding containers
// or an unrelated Settings row elsewhere in the accessibility tree.
const controlsAt=nodes=>nodes.filter(n=>['Button','Link','Key','Switch','Slider','TextField','TextView','SearchField','Icon','Cell','Tab'].includes(n.type))
function accountTarget(nodes){
  const controls=controlsAt(nodes)
  return (controls.length?controls:nodes.filter(n=>n.type==='StaticText')).some(n=>forbidden.test(n.label||''))
}
function inBounds(d,x,y){
  check(x>=0&&y>=0&&x<d.size.width&&y<d.size.height,'Point outside the iPhone screen.')
}
export async function perform(d,a,{signal,approve,phase,rawRPC=false,confirmation,snapshot,bindings,observed}){
  validate(a)
  const guard=()=>signal.throwIfAborted()
  guard()
  if(snapshot){
    if(a.kind==='waitFor'||a.kind==='waitGone')return {action:describe(a),verified:true,detail:a.kind==='waitFor'?'Visible':'No longer visible',app:snapshot.app}
    check(a.kind==='waitTap','Unexpected wait state.')
    a={kind:'tap',label:a.label}
  }
  if(a.kind==='launch')phase('Finding app')
  const destination=a.kind==='launch'?await d.resolve(a.app):null
  guard()
  const rotation=a.kind==='gesture'&&['portrait','landscape'].includes(a.name)
  const quick=!confirmation&&(rotation||(['home','switcher'].includes(a.kind)||(destination&&(!rawRPC||!reviewRPC({a,app:destination,nodes:[]})))))
  phase('Checking screen')
  // Vertical scrolling needs geometry changes, not an expensive visibility
  // query for every element. Review still uses the normal visible-only tree.
  const compareGeometry=a.kind==='scroll'&&!confirmation&&['up','down'].includes(a.direction)
  const preferGrid=a.kind==='moveIcon'&&!rawRPC&&!confirmation
  let before=snapshot??(quick?{nodes:[]}:await observe(d,a.kind==='close'||compareGeometry,preferGrid))
  if(a.kind==='moveIcon'&&before.app!==spring){
    guard()
    await d.mobile('pressButton',{name:'home'})
    await sleep(650,undefined,{signal})
    before=await observe(d,false,preferGrid)
    check(before.app===spring,'Go to the Home Screen first.')
  }
  const {nodes,app}=before
  const resolve=(label,from)=>bindings?.has(label)
    ?resolveControl(bindings.get(label),app,nodes,d.size):pointFor(nodes,d.size,label,from)
  const display=label=>bindings?.get(label)?.display??label
  const text=describe({...a,label:display(a.label),from:display(a.from),to:display(a.to)})
  if(a.kind==='tapSequence'){
    check(!rawRPC&&!confirmation&&bindings&&!nodes.some(n=>['Alert','Sheet','SecureTextField','Keyboard','TextField','TextView','SearchField'].includes(n.type)),
      'Use individual taps on this screen.')
    const points=a.refs.map(ref=>{
      const bound=bindings.get(ref)
      check(bound?.node.type==='Key'&&bound.node.label&&bound.display===bound.node.label,'Only visible keypad keys can be grouped.')
      const point=resolve(ref)
      inBounds(d,point.x,point.y)
      const local=controlsAt(hits(nodes,point)).filter(n=>n.type!=='Cell')
      check(local.length===1&&local[0].type==='Key'&&!accountTarget(local),'Keypad changed. Check the phone.')
      return point
    })
    guard()
    phase('Tapping keys')
    await dispatchKeys(d,points,signal)
    guard()
    phase('Verifying')
    let after=await observe(d)
    if(a.expected){
      for(let i=0;i<2&&after.app===app&&!matchesReadout(after.nodes,a.expected);i++){
        await sleep(110,undefined,{signal});guard()
        after=await observe(d)
      }
      const verified=after.app===app&&matchesReadout(after.nodes,a.expected)
      return {action:verified?a.expected.join(' = '):text,app:after.app,verified,
        answer:verified?a.expected.at(-1):undefined,
        detail:verified?'Matched the complete readout':'Display mismatch. Check the phone. No keys were repeated.'}
    }
    const content=items=>JSON.stringify(items.filter(n=>!['Key','Button','Application'].includes(n.type))
      .map(n=>[n.type,n.label,n.value]).sort())
    const changed=after.app===app&&content(nodes)!==content(after.nodes)
    const verified=changed&&displayState(after.nodes)!=='expression and result'
    return {action:text,app:after.app,verified,detail:verified?'Input changed':'No confirmed answer. Check the display.'}
  }
  if(a.kind==='inspect')return {action:text,verified:true,detail:(nodes.find(n=>n.type==='Application')?.label||app)+' · '+nodes.length+' visible elements'}
  async function confirm(extra={}){
    guard()
    await approve({action:text,app,reason:confirmation,...extra})
    guard()
    await unlocked(d)
    phase('Rechecking')
    check((await observe(d,a.kind==='close'||compareGeometry)).fingerprint===before.fingerprint,'Screen changed. Review and try again.')
    guard()
  }
  if(rotation){
    if(confirmation)await confirm()
    phase('Rotating')
    return rotate(d,a.name,signal)
  }
  if(a.kind==='close')return closeApp(d,a,{before,signal,phase,rawRPC,confirmation,review:confirm})
  if(a.kind==='find'){
    let current=before
    for(let i=0;i<=4;i++){
      guard()
      try{
        target(current.nodes,a.label)
        return {action:text,verified:true,detail:'Found visible control',app}
      }catch(e){if(!(e instanceof Missing))throw e}
      if(i===4||rawRPC&&reviewRPC({a:{kind:'scroll',direction:'down'},nodes:current.nodes,app}))break
      phase('Searching')
      await swipe(d,'up')
      await sleep(400,undefined,{signal})
      const next=await observe(d)
      if(next.app!==app||next.fingerprint===current.fingerprint)break
      current=next
    }
    return {action:text,verified:false,detail:'Could not find a unique control'}
  }
  let execute,expected,review=!!confirmation,point,field,move
  if(a.kind==='launch'){
    expected=destination
    check(!restricted(expected),'That app is restricted.')
    review=!quick
    execute=()=>d.mobile('activateApp',{bundleId:expected})
  }else if(a.kind==='home'){
    expected=spring
    execute=()=>d.mobile('pressButton',{name:'home'})
  }else if(a.kind==='switcher'){
    execute=()=>d.appSwitcher()
  }else if(a.kind==='scroll'){
    review ||= rawRPC&&reviewRPC({a,nodes,app})
    execute=()=>swipe(d,opposite(a.direction))
  }else{
    const accountScreen=nodes.some(n=>n.type==='SecureTextField'||
      (['Alert','Sheet'].includes(n.type)&&/^(Apple Account|Apple ID|Manage Apple Account|Sign in to your iPhone)$/i.test(n.label||'')))
    const accountMessage='Account or credential screen detected. Continue on the phone.'
    if(a.kind!=='tap')check(!accountScreen,accountMessage)
    if(a.kind==='gesture'){
      if(a.name==='spotlight')check(app===spring,'Open Home before Spotlight.')
      review ||= rawRPC&&reviewRPC({a:{kind:'scroll',direction:'down'},nodes,app})
      execute=()=>gesture(d,a.name)
    }else if(['tap','longPress','doubleTap'].includes(a.kind)){
      point=snapshot?.waitPoint??(a.label?resolve(a.label):{x:a.x,y:a.y})
      inBounds(d,point.x,point.y)
      const actual=hits(nodes,point)
      const controls=controlsAt(actual).filter(n=>n.type!=='Cell')
      const dismiss=a.kind==='tap'&&controls.length===1&&isDismissButton(controls[0])&&
        (!a.label||a.label.startsWith('@')||/^\d+\s*,\s*\d+$/.test(a.label)||target(nodes,a.label)===controls[0])
      check(!accountScreen||dismiss,accountMessage)
      check(dismiss||!accountTarget(actual),'Account actions are disabled.')
      const hit={kind:'tap',label:a.label?.startsWith('@')?undefined:a.label}
      review ||= rawRPC&&reviewRPC({a:hit,nodes,app,point})
      execute=()=>a.kind==='longPress'?d.mobile('touchAndHold',{...point,duration:0.95}):d.mobile(a.kind,point)
    }else if(a.kind==='type'||a.kind==='writeNote'){
      const note=a.kind==='writeNote'
      if(note)check(!rawRPC&&app==='com.apple.mobilenotes','Open a note first.')
      check(nodes.some(n=>n.type==='Keyboard'||(n.focused&&/Field|TextView/.test(n.type))),'Tap a text field first.')
      const active=await d.cmd('/element/active')
      const id=active?.['element-6066-11e4-a52e-4f735466cecf']
      check(typeof id==='string'&&/^[a-z0-9-]+$/i.test(id),'Tap a text field first.')
      field='/element/'+id
      const type=await d.cmd(field+'/name')
      check(/^XCUIElementType(TextField|SearchField|TextView)$/.test(type),'Choose a regular text or search field.')
      if(note)check(type==='XCUIElementTypeTextView','Tap the note body first.')
      const fieldLabel=rawRPC?await d.cmd(field+'/attribute/label'):''
      review ||= rawRPC&&reviewRPC({a,nodes,app,fieldLabel})
      execute=async()=>{
        const current=await d.cmd('/element/active')
        if(note)check(await d.active()===app,'Notes is no longer open.')
        check(current?.['element-6066-11e4-a52e-4f735466cecf']===id,'The focused field changed. Try again.')
        guard()
        await d.cmd(field+'/value',{text:a.text})
      }
    }else if(['drag','holdDrag','move','moveIcon'].includes(a.kind)){
      if(a.kind==='moveIcon'){
        const bound=bindings?.get(a.from)
        if(bound){
          check(bound.node.type==='Icon','Select a Home Screen icon.')
          resolve(a.from)
          const slot=bound.emptySlots?.find(pt=>pt.slot===a.to)
          if(slot&&!iconGrid(before,d.size).empty.some(p=>p.slot===slot.slot&&Math.hypot(p.x-slot.x,p.y-slot.y)<6))
            throw new Missing('The empty slot changed. Inspect the Home Screen again.')
        }
        if(pageTargets.has(a.to)){
          if(confirmation)await confirm()
          return movePage(d,before,bound?.node.label??a.from,a.to,{signal,phase,action:text,
            read:async()=>{guard();await unlocked(d);guard();return observe(d,false,true)}})
        }
        move=iconMove(before,d.size,{...a,from:bound?.node.label??a.from})
      }
      else if(a.kind==='move'){
        const from=resolve(a.from)
        move={from,to:resolve(a.to,from)}
      }else move={from:{x:a.fromX,y:a.fromY},to:{x:a.toX,y:a.toY}}
      const {from,to,group}=move
      const coords={fromX:from.x,fromY:from.y,toX:to.x,toY:to.y}
      inBounds(d,from.x,from.y);inBounds(d,to.x,to.y)
      const icon=app===spring&&hits(nodes,from).some(n=>n.type==='Icon')
      const held=icon||a.kind!=='drag'
      for(const pt of [from,to]){
        const local=hits(nodes,pt)
        check(!accountTarget(local),'Account actions are disabled.')
        if(local.some(n=>['Button','Switch','Slider','Link'].includes(n.type)))review ||= rawRPC&&reviewRPC({a:{kind:'tap'},nodes,app,point:pt})
      }
      review ||= rawRPC&&reviewRPC({a:{kind:'drag',...coords},nodes,app})
      execute=()=>held?d.mobile('dragFromToWithVelocity',{...coords,pressDuration:icon?1.25:0.75,holdDuration:group?0.95:0.06,velocity:400}):
        d.mobile('dragFromToForDuration',{duration:0.35,...coords})
    }
  }
  guard()
  if(review){
    const nearby=point?hits(nodes,point).find(n=>n.label)?.label:null
    await confirm({point,nearby,destination:expected})
  }
  guard()
  phase(a.kind==='writeNote'||text.startsWith('Type ')?'Typing':a.kind==='launch'?'Opening app':'Acting')
  const fastMove=preferGrid&&!move.group&&!!d.cmd
  if(fastMove)await withShortAnimationWait(d,signal,execute)
  else await execute()
  phase('Verifying')
  await sleep(fastMove?120:expected?140:400,undefined,{signal})
  guard()
  if(a.kind==='switcher'){
    const state=await observe(d)
    const verified=state.nodes.some(n=>/app ?switcher|app ?card|app ?layout|recent apps/i.test(n.label||'')||n.type==='AppSwitcher')
    return {action:text,verified,detail:verified?'App Switcher detected':'Gesture sent. Check the screen.',app:state.app}
  }
  if(expected){
    let actual=await d.active()
    // From the switcher a Home press can return to the selected app first.
    if(a.kind==='home' && actual!==spring){
      guard()
      await d.mobile('pressButton',{name:'home'})
      await sleep(550,undefined,{signal})
      actual=await d.active()
    }
    for(let i=0;actual!==expected&&i<3;i++){
      await sleep(350,undefined,{signal}); actual=await d.active()
    }
    check(actual===expected,'Couldn’t verify the foreground app. Check your iPhone.')
    await d.refreshSize?.()
    return {action:text,verified:true,detail:expected===spring?'Home screen confirmed':'Foreground app confirmed',app:actual}
  }
  if(field){
    const value=await d.cmd(field+'/attribute/value')
    const verified=typeof value==='string'&&value.includes(a.text)&&await d.active()===app
    return {action:text,verified,detail:verified?'Text found in field':'Text mismatch. Check the phone.',app}
  }
  let after=await observe(d,compareGeometry,preferGrid)
  if(a.kind==='moveIcon'){
    const editing=s=>s.app===spring&&s.nodes.some(n=>n.type==='Button'&&n.label==='Done')
    const name=iconsOnPage(before,d.size).find(n=>center(n).x===move.from.x&&center(n).y===move.from.y)?.label
    const atDestination=()=>{
      const matches=iconsOnPage(after,d.size).filter(n=>n.label===name)
      if(matches.length!==1||move.group)return false
      const {x,y}=center(matches[0])
      return Math.hypot(x-move.to.x,y-move.to.y)<d.size.width*.14&&Math.hypot(x-move.from.x,y-move.from.y)>15
    }
    // Only retry a read. A late animation must never cause a second drag.
    let exited=false
    for(let i=0;i<3&&!move.group&&after.app===spring;i++){
      guard()
      if(!editing(before)&&editing(after)&&!exited){
        await d.mobile('pressButton',{name:'home'})
        exited=true
      }else if(atDestination()&&(editing(before)||!editing(after)))break
      await sleep(fastMove?165:420,undefined,{signal})
      after=await observe(d,false,preferGrid)
    }
    const verified=atDestination()&&(editing(before)||!editing(after))
    return {action:text,verified,detail:verified?'Icon moved':'Check the Home Screen layout',app:after.app}
  }
  if(!compareGeometry&&before.app===after.app)observed?.(after)
  const verified=before.fingerprint!==after.fingerprint
  return {action:text,verified,detail:verified?'Screen change observed':'No verifiable change. Check the phone.',app:after.app}
}
