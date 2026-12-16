import {Problem,check,norm,spring,safari} from './device.mjs'
import {Missing,Ambiguous,center,iconGrid} from './targets.mjs'
import {displayState} from './display.mjs'
import {inspectionOptions,matchesNode} from './inspection.mjs'
import {plan} from './intent.mjs'

// Only share navigation terms, user word matches, keypad legends and control geometry.
// Images use a separate, native-only path. Never copy a frame into progress.
const safeLabels='Not Now|Dismiss|Later|Search|Search Field|Back|Cancel|Close|Done|Next|Previous|Home|Today|Games|Apps|Arcade|Library|Browse|Tabs|Bookmarks|History|Favorites|Recents|General|Settings|Explore|Maps|Photos|Play|Pause|Return|Go|Clear|More|Edit|Menu|Directions|New Tab|New Note|Compose|Address|Show All Tabs|All Tabs|Continue|Add|Share|Send|Save|Delete|Remove|Buy|Install|Get|OK'.split('|')
const appNames=new Map([[spring,'Home'],[safari,'Safari'],['com.apple.AppStore','App Store'],['com.apple.Preferences','Settings'],['com.apple.calculator','Calculator'],['com.apple.mobilenotes','Notes']])
const controls=new Set(['Button','Icon','Tab','SearchField','TextField','TextView','Slider','Switch','Link','Cell','Key','Keyboard','Alert','Sheet','SecureTextField'])
export function observation({app,nodes,viewport},instruction,bindings=new Map(),generation=1,options=inspectionOptions(),visual=false){
  const names=new Map(safeLabels.map(s=>[norm(s),s]))
  if(app===spring)names.set('kap','Kap')
  const words=instruction.match(/[\p{L}\p{N}]+/gu)||[]
  for(let i=0;i<words.length;i++)for(let j=1;j<=4&&j<=words.length-i;j++){
    const t=words.slice(i,i+j).join(' ')
    if(t.length>1&&t.length<=50)names.set(norm(t),t)
  }
  // iOS may combine a title and subtitle into one accessibility label.
  // Match only the title. Never return the remainder of the label.
  const requested=new Map([...names].filter(([s])=>s.length>=3&&norm(instruction).includes(s)))
  const emptySlots=app===spring&&viewport?iconGrid({app,nodes},viewport).empty:undefined
  const visible=[],types={}
  let count=0
  const secure=nodes.some(n=>n.type==='SecureTextField')
  const keyboard=nodes.some(n=>n.type==='Keyboard')
  for(const n of nodes){
    if(!controls.has(n.type))continue
    types[n.type]=(types[n.type]||0)+1
    if(!matchesNode(n,viewport,options)||!n.enabled||!n.rect||['TextView','TextField','SecureTextField','Keyboard','Alert','Sheet'].includes(n.type))continue
    const {x,y}=center(n)
    if(x<0||y<0||viewport&&(x>=viewport.width||y>=viewport.height))continue
    // Keypad legends are controls. Never include the display value, typed
    // content, keyboard predictions or a secure keypad.
    const key=n.type==='Key'&&!keyboard&&!secure&&n.label?.length<=36&&!/[\r\n@]|\d{5}/.test(n.label)
    let label=key?n.label:names.get(norm(n.label))
    if(!label&&['Button','Link','Cell','Tab'].includes(n.type)&&!secure){
      const title=norm(n.label?.split(/[,;:|•\n]| [–—-] /u,1)[0])
      label=requested.get(title)
    }
    if(n.type==='Cell'&&!label)continue
    // Some Home icons have build suffixes. Only return words the user said.
    if(!label&&app===spring&&n.type==='Icon'){
      const title=norm(n.label)
      const match=[...names].filter(([s])=>s.length>=5&&title.startsWith(s)&&
        nodes.filter(k=>k.type==='Icon'&&norm(k.label).startsWith(s)).length===1)
        .sort(([a],[b])=>b.length-a.length)[0]
      if(match&&words.length&&norm(instruction).includes(match[0]))label=match[1]
    }
    if(!label&&(secure||!visual&&!['Button','Switch','Slider','Tab'].includes(n.type)))continue
    if(count++<options.offset)continue
    if(visible.length>=options.limit)continue
    const ref='@c'+generation+'_'+(visible.length+1)
    visible.push({ref,type:n.type,...(label?{label}:{}),x,y})
    bindings.set(ref,{app,emptySlots,node:{type:n.type,label:n.label,rect:{...n.rect}},
      viewport:viewport&&{...viewport},display:label||n.type+' at '+x+', '+y})
  }
  const editor=app==='com.apple.mobilenotes'&&nodes.some(n=>n.type==='TextView')
    ?(keyboard||nodes.some(n=>n.type==='TextView'&&n.focused)?'focused':'visible'):undefined
  const nextOffset=count>options.offset+options.limit?options.offset+options.limit:undefined
  return {nextOffset,editor,emptySlots,readout:displayState(nodes),screen:appNames.get(app)||'app',viewport,types,visible}
}
function selectBindings(action,available){
  const result=new Map()
  for(const value of action.refs??[action.label,action.from,action.to]){
    if(!/^@c\d+_/.test(value))continue
    check(available.has(value)&&['tap','doubleTap','longPress','move','moveIcon','tapSequence'].includes(action.kind),
      'Unknown screen reference. Inspect again.')
    result.set(value,available.get(value))
  }
  return result
}
const same=a=>JSON.stringify(a)
const canRecover=a=>['tapSequence','tap','longPress','doubleTap','move','moveIcon'].includes(a.kind)
export class PhoneREPL {
  constructor(memory,model=plan){this.memory=memory;this.model=model}
  async evaluate(instruction,{source,signal,phase,read,execute,interrupted,initial,look}){
    let progress=interrupted?{interrupted}:undefined
    const done=[],seen=new Set()
    let bindings=new Map()
    if(initial)progress={...progress,done:[],observation:observation(initial,instruction,bindings,0)}
    const memory=this.memory?.forCommand?.()??this.memory
    const canLook=!!look&&['typed','dictation'].includes(source)
    let operations=0,image,lookedAt=-1
    for(let turn=0;turn<8;turn++){
      signal.throwIfAborted()
      phase(image?'Using image':turn?'Thinking':'Planning')
      const steps=await this.model(instruction,signal,{source,memory,progress,canLook,image})
      const hadImage=!!image
      image=undefined
      signal.throwIfAborted()
      let again=false,missing,confirmation,inspection
      for(const a of steps){
        signal.throwIfAborted()
        if(a.kind==='confirm'){confirmation=a.reason;continue}
        if(a.kind==='answer'){
          check(hadImage&&steps.length===1,'No fresh image for this answer.')
          return a.text
        }
        if(a.kind==='observe'||a.kind==='look'){inspection=a;again=true;break}
        check(operations+(a.refs?.length??1)<=20,'Reached the action limit. Check the screen.')
        if(progress?.done?.some(v=>same(v)===same(a))&&!['inspect','scroll','home'].includes(a.kind))
          throw new Problem('That step already ran. Check the screen.')
        try{
          const selected=selectBindings(a,bindings)
          const row=await execute(a,confirmation,selected)
          confirmation=undefined
          if(!row.verified)return
          operations+=a.refs?.length??1
          const completed={...a}
          if(a.refs)completed.refs=a.refs.map(ref=>selected.get(ref).display)
          for(const field of ['label','from','to']){
            const b=selected.get(a[field])
            if(b)completed[field]=b.display
          }
          done.push(completed)
        }catch(e){
          // A lookup failed BEFORE dispatch. Never auto-retry an action that may have run.
          if(confirmation||!(e instanceof Missing||e instanceof Ambiguous)||!canRecover(a))throw e
          missing=a;again=true;break
        }
      }
      if(!again)return
      signal.throwIfAborted()
      const visual=inspection?.kind==='look'
      if(visual)check(canLook&&lookedAt!==operations&&turn<7,'Screen image unavailable. Check the panel settings.')
      phase(visual?'Capturing':'Observing')
      bindings=new Map()
      const state=visual?await look():await read()
      signal.throwIfAborted()
      if(visual){image=state.image;lookedAt=operations}
      const screen=observation(state,instruction,bindings,turn+1,inspection?.options,visual)
      const key=same([visual,inspection?.options,screen.screen,screen.viewport,screen.visible.map(({ref,...item})=>item),done.length])
      check(!seen.has(key),'No new controls appeared. Try naming a visible item.')
      seen.add(key)
      // A completed reference retains only its already-filtered description.
      progress={done:[...done],missing,observation:screen}
    }
    throw new Problem('Reached the observation limit. Check the screen.')
  }
}
