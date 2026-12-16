import {Session} from './session.mjs'
import {randomUUID} from 'node:crypto'
import {check,Problem} from './device.mjs'
import {pageSnapshot} from './inspection.mjs'
import {captureForLook} from './vision.mjs'
import {PhoneREPL} from './repl.mjs'
import {validate} from './intent.mjs'
import {unlocked,observe,perform} from './actions.mjs'
import {waits,waitForTarget} from './wait.mjs'
import {Drafts} from './speech.mjs'

export class Control {
  constructor(device,memory=new Session()){this.d=device;this.memory=memory;this.repl=new PhoneREPL(memory)}
  tail=Promise.resolve()
  waiting=0
  drafts=new Drafts()
  busy=false
  phase=''
  error=''
  retry=0
  // All WDA traffic shares this FIFO. An operation owns the action slot until verified.
  serial(fn){
    this.waiting++
    const next=this.tail.then(fn).finally(()=>this.waiting--)
    this.tail=next.catch(()=>{})
    return next
  }
  status(ui=false){
    const d=this.d
    return {connection:d.state,locked:!!d.locked,os:d.os,size:d.size,phase:this.phase,busy:this.busy,
      awaiting:!!this.review,error:this.error,review:ui?this.review:undefined,
      transcript:ui&&this.fromUI?this.transcript:undefined}
  }
  async ready(){
    try{await unlocked(this.d);await this.d.refreshSize?.();this.error='';this.retry=0}
    catch(e){this.error=e instanceof Problem?e.message:'Unable to connect. Check the USB cable.'
      this.retry=Date.now()+(this.d.locked?1600:6500);throw e}
  }
  // Queue behind a heartbeat instead of missing the dictation window. Drop
  // superseded reads before starting expensive accessibility work.
  discardPrefetch(){
    if(this.prefetch)this.prefetch.cancelled=true
    this.prefetch=null
  }
  prime(ticket){
    if(!this.d.sid||this.busy||this.review||this.d.locked)return
    this.discardPrefetch()
    const item=this.prefetch={ticket,started:performance.now(),sid:this.d.sid}
    const stale=()=>item.cancelled||item.sid!==this.d.sid||performance.now()-item.started>=2400
    item.reading=this.serial(async()=>{
      if(stale())return
      await this.ready()
      if(stale())return
      const state=await observe(this.d,false,true)
      if(!stale())return {...state,viewport:{width:this.d.size.width,height:this.d.size.height}}
    }).catch(()=>undefined).finally(()=>{item.ms=Math.round(performance.now()-item.started)})
    const expire=setTimeout(()=>{if(this.prefetch===item)this.discardPrefetch()},2500)
    expire.unref()
  }
  steer(){
    if(!this.busy||!this.fromUI||this.review)return false
    this.interrupted=this.activeStep?.app&&['launch','close'].includes(this.activeStep.kind)?
      {app:this.activeStep.app,kind:this.activeStep.kind}:undefined
    this.steering=true
    this.stop()
    return true
  }
  stop(){
    if(!this.steering)this.interrupted=undefined
    this.discardPrefetch()
    this.drafts.discard()
    this.abort?.abort()
    this.answer?.(false)
    if(this.busy)this.phase='Stopping'
    return {stopped:true}
  }
  approve=details=>{
    this.phase='Review on Mac'
    return new Promise((resolve,reject)=>{
      const id=randomUUID()
      this.review={id,...details}
      const timer=setTimeout(()=>this.answer?.(false),45000)
      this.answer=ok=>{
        clearTimeout(timer)
        this.review=this.answer=null
        if(ok)resolve()
        else reject(new Problem('Cancelled. No further steps taken.'))
      }
    })
  }
  confirm({id,allow}){
    check(this.review&&id===this.review.id&&typeof allow==='boolean','Review expired.')
    this.answer(allow)
    return {accepted:true}
  }
  async run(method,p={},ui=false){
    if(method==='Device.status')return this.status(ui)
    if(method==='Control.stop')return this.stop()
    if(method==='Control.confirm'&&ui)return this.confirm(p)
    check(!this.busy,'Another command is running. Wait or press Stop.')
    if(method==='Agent.voice'&&(!this.prefetch||this.prefetch.ticket!==p.ticket))this.prime(p.ticket)
    const cached=method==='Agent.voice'&&this.prefetch?.ticket===p.ticket?this.prefetch:null
    if(cached)this.prefetch=null
    else this.discardPrefetch()
    this.busy=true
    this.steering=false;this.activeStep=null
    this.fromUI=ui
    this.transcript=''
    const signal=(this.abort=new AbortController()).signal
    const results=[]
    const start=performance.now()
    const timings={turns:0,images:0,phases:{}}
    let since=start
    const phase=s=>{
      const now=performance.now()
      if(this.phase){
        const key=this.phase
        timings.phases[key]=(timings.phases[key]??0)+Math.round(now-since)
      }
      if(s==='Planning'||s==='Thinking'||s==='Using image')timings.turns++
      since=now
      this.phase=s
    }
    try{
      const d=this.d
      if(method==='Session.clear'&&ui){
        this.interrupted=undefined;this.lastRun=undefined;this.memory.clear()
        return {cleared:true}
      }
      if(['Screen.capture','Accessibility.snapshot','Safari.contexts','Safari.snapshot'].includes(method)){
        this.phase='Inspecting'
        return await this.serial(async()=>{
          await this.ready()
          signal.throwIfAborted()
          if(method==='Screen.capture')return {data:(await d.frame()).toString('base64'),size:d.size}
          if(method==='Accessibility.snapshot')return pageSnapshot(await observe(d),d.size,p)
          if(method==='Safari.contexts')return {contexts:await d.contexts(p.origin)}
          return d.dom(p.id,p.origin)
        })
      }
      const read=(cancel=signal,preferGrid=false)=>this.serial(async()=>{
        cancel.throwIfAborted()
        await this.ready()
        cancel.throwIfAborted()
        return {...await observe(d,false,preferGrid),viewport:{width:d.size.width,height:d.size.height}}
      })
      // Planner calls decide their own confirmation. Direct authenticated RPC
      // primitives from other clients have no planner or user instruction.
      const rawRPC=!ui&&method!=='Agent.run'
      // A tap's verification is already a fresh visible tree. Hand it to an
      // immediately following observe only, never to dispatch or a wait.
      let verifiedScreen
      const readForPlan=()=>{
        const recent=verifiedScreen
        verifiedScreen=undefined
        if(recent&&performance.now()-recent.at<250&&recent.sid===d.sid&&!d.locked&&
           recent.viewport.width===d.size.width&&recent.viewport.height===d.size.height)
          return {...recent.state,viewport:recent.viewport}
        return read(signal,true)
      }
      const execute=async (a,confirmation,bindings)=>{
        signal.throwIfAborted()
        verifiedScreen=undefined
        const expectedApp=this.activeStep?.kind==='launch'?results.at(-1)?.app:undefined
        this.activeStep=a
        if(ui&&a.kind==='tapSequence')this.memory.lastAnswer=undefined
        let snapshot
        if(waits.has(a.kind)){
          validate(a)
          phase('Waiting')
          snapshot=await waitForTarget(a,{read,signal,size:d.size,expectedApp})
        }
        signal.throwIfAborted()
        if(!snapshot)phase('Connecting')
        const result=await this.serial(async()=>{
          signal.throwIfAborted()
          await this.ready()
          signal.throwIfAborted()
          if(snapshot)check(await d.active()===snapshot.app,'App changed while waiting. Nothing was tapped.')
          return perform(d,a,{signal,snapshot,bindings,rawRPC,confirmation,phase,approve:this.approve,
            observed:state=>{verifiedScreen={state,sid:d.sid,at:performance.now(),viewport:{width:d.size.width,height:d.size.height}}}})
        })
        results.push(result)
        this.afterAction?.(a.kind)
        if(ui&&!signal.aborted&&result.verified){
          const record=a.kind==='waitTap'?{kind:'tap',label:a.label}:a.kind==='writeNote'?{kind:'type'}:a
          this.memory.remember(record,result)
        }
        return result
      }
      if(method==='Agent.voice'||method==='Agent.run'){
        phase(method==='Agent.voice'?'Transcribing':'Preparing')
        this.transcript=method==='Agent.voice'?(await this.drafts.finish(p.ticket,p.wav,signal)).replace(/[\r\n\t]+/g,' ').trim():p.text
        signal.throwIfAborted()
        const source=method==='Agent.voice'?'dictation':ui?'typed':'agent'
        const interrupted=source==='dictation'?this.interrupted:undefined
        this.interrupted=undefined
        phase('Preparing')
        // Give a nearly-finished read a small head start over a second Sol call.
        let initial
        if(cached&&cached.sid===d.sid&&performance.now()-cached.started<2400){
          let timer
          try{
            initial=await Promise.race([cached.reading,new Promise(resolve=>{timer=setTimeout(resolve,180)})])
          }finally{clearTimeout(timer)}
          if(cached.sid!==d.sid||performance.now()-cached.started>=2400||d.locked)initial=undefined
        }
        timings.prefetched=!!initial
        timings.prefetchMs=cached?.ms??null
        signal.throwIfAborted()
        const look=ui&&p.allowVision===true?()=>this.serial(async()=>{
          signal.throwIfAborted()
          await this.ready()
          const state=await captureForLook(d,signal)
          timings.images++
          return state
        }):undefined
        const answer=await this.repl.evaluate(this.transcript,{source,signal,phase,read:readForPlan,execute,interrupted,initial,look})
        signal.throwIfAborted()
        if(answer&&look)return {transcript:this.transcript,results,screenAnswer:answer,verified:false}
      }else{
        const kinds={'Accessibility.waitFor':'waitFor','Accessibility.waitGone':'waitGone','Input.tapWhenVisible':'waitTap',
          'App.launch':'launch','App.close':'close','Home.moveIcon':'moveIcon','Input.move':'move','Input.gesture':'gesture','Input.find':'find',
          'Input.longPress':'longPress','Input.doubleTap':'doubleTap','Input.holdDrag':'holdDrag','Device.home':'home','Device.appSwitcher':'switcher','Input.tap':'tap','Input.type':'type','Input.scroll':'scroll','Input.drag':'drag'}
        check(Object.hasOwn(kinds,method),'Unknown method.')
        await execute(validate({...p,kind:kinds[method]}))
      }
      signal.throwIfAborted()
      return {transcript:this.transcript,results,verified:results.length>0&&results.every(x=>x.verified)}
    }catch(e){
      const err=signal.aborted?new Problem('Stopped. Check the phone for any action already in progress.'):e
      err.stopped=signal.aborted&&!this.steering
      err.partial={transcript:this.transcript,results,phase:this.phase}
      throw err
    }finally{
      if(cached)cached.cancelled=true
      if(method==='Agent.voice'||method==='Agent.run'){
        phase('')
        this.lastRun={...timings,totalMs:Math.round(performance.now()-start)}
      }
      this.phase='';this.transcript='';this.busy=false;this.abort=null
    }
  }
}
