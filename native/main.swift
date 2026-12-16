import AppKit

let blue=NSColor(srgbRed:0.19,green:0.43,blue:1,alpha:1)
let ink=NSColor(srgbRed:0.078,green:0.089,blue:0.112,alpha:1)
let muted=NSColor(srgbRed:0.71,green:0.74,blue:0.8,alpha:1)
let phoneWidth:CGFloat=226,phoneHeight:CGFloat=491
let size=NSSize(width:phoneWidth+10,height:phoneHeight+58)

func roundBox(_ v:NSView,_ color:NSColor,_ radius:CGFloat){
    v.wantsLayer=true
    v.layer?.backgroundColor=color.cgColor
    v.layer?.cornerRadius=radius
    v.layer?.cornerCurve = .continuous
    v.layer?.masksToBounds=true
}
func label(_ s:String,_ f:CGFloat,_ weight:NSFont.Weight = .regular,_ color:NSColor = .white)->NSTextField{
    let l=NSTextField(labelWithString:s)
    l.textColor=color;l.font = .systemFont(ofSize:f,weight:weight)
    l.lineBreakMode = .byTruncatingTail
    l.maximumNumberOfLines=1
    return l
}
final class FloatPanel:NSPanel {
    override var canBecomeKey:Bool{true}
    override var canBecomeMain:Bool{false}
    override func close(){NSApp.terminate(nil)}
    override func performClose(_ sender:Any?){NSApp.terminate(nil)}
}
final class TitleStrip:NSView{
    var clicked:()->Void={}
    override func acceptsFirstMouse(for event:NSEvent?)->Bool{true}
    override func hitTest(_ point:NSPoint)->NSView?{super.hitTest(point)==nil ? nil:self}
    override func mouseDown(with event:NSEvent){
        let origin=NSEvent.mouseLocation
        window?.performDrag(with:event)
        let p=NSEvent.mouseLocation
        if hypot(p.x-origin.x,p.y-origin.y)<3 {clicked()}
    }
}
final class Mic:NSButton {
    var down:()->Void={}
    var up:(Double)->Void={_ in}
    var when=0.0
    override func acceptsFirstMouse(for event:NSEvent?)->Bool{true}
    override func mouseDown(with event:NSEvent){when=event.timestamp;down()}
    override func mouseUp(with event:NSEvent){if when>0 {up(event.timestamp-when)};when=0}
    override func performClick(_ sender:Any?){down();up(0)}
}
final class Phone:NSImageView{
    var start:NSPoint?
    var began:TimeInterval=0
    var gestureHandler:(NSPoint,NSPoint,Bool)->Void={_,_,_ in}
    var didScroll:(String)->Void={_ in}
    var lastScroll:TimeInterval=0
    var overlay:CAShapeLayer?
    override func acceptsFirstMouse(for event:NSEvent?)->Bool{true}
    override var mouseDownCanMoveWindow:Bool{false}
    func location(_ event:NSEvent)->NSPoint{
        let p=convert(event.locationInWindow,from:nil)
        return NSPoint(x:min(bounds.width-1,max(0,p.x)),y:min(bounds.height-1,max(0,p.y)))
    }
    override func mouseDown(with event:NSEvent){
        guard image != nil else{return}
        start=location(event);began=event.timestamp
        let oval=CAShapeLayer()
        oval.fillColor=blue.withAlphaComponent(0.35).cgColor;oval.strokeColor=NSColor.white.cgColor
        oval.lineWidth=1.5
        overlay=oval;layer?.addSublayer(oval)
        mouseDragged(with:event)
    }
    override func mouseDragged(with event:NSEvent){
        let p=location(event)
        overlay?.path=CGPath(ellipseIn:NSRect(x:p.x-10,y:p.y-10,width:20,height:20),transform:nil)
    }
    override func mouseUp(with event:NSEvent){
        overlay?.removeFromSuperlayer();overlay=nil
        if let a=start {gestureHandler(a,location(event),event.timestamp-began>=0.55)}
        start=nil
    }
    override func scrollWheel(with event:NSEvent){
        if event.timestamp-lastScroll>0.8 && abs(event.scrollingDeltaY)>1 && event.momentumPhase.isEmpty {
            lastScroll=event.timestamp;didScroll(event.scrollingDeltaY<0 ? "down":"up")
        }
    }
}

final class App:NSObject, NSApplicationDelegate, NSTextFieldDelegate {
    var panel:FloatPanel!
    let bridge=Bridge(), voice=Voice(), screen=Phone()
    let bar=TitleStrip(), mic=Mic(), quit=NSButton(), dot=NSView()
    let headline=label("iphone-use",11.5,.semibold),sub=label("Connecting…",10.5,.regular,muted)
    let homeButton=NSButton(),appsButton=NSButton(),meter=NSView(),progress=NSView(),hint=label("Ask Codex",12,.semibold)
    let placeholder=label("Connecting over USB…",12,.medium,muted)
    let composer=NSView(),field=NSTextField(),history=label("",11,.regular,muted)
    let review=NSView(),detail=label("",12,.medium),allow=NSButton(),cancel=NSButton()
    var ready=false,busy=false,ending=false,blocked=false,heldMic=false
    var phase="",message="",last="",reviewID="",transcript="",offline="Connecting over USB…"
    var lastVoice=""
    let imageAnswer=label("",12,.medium)
    var imageTimer:Timer?
    var shareWhenNeeded:Bool { !UserDefaults.standard.bool(forKey:"disableScreenImages") }
    var draftID=0, draft="", voiceTurn=false, steering=false
    var replacement:Object?
    var count=0,pending=0,subTimer:Timer?,lastFrame=Date.distantPast
    var keyMonitor:Any?
    var deviceSize=NSSize(width:440,height:956)
    private var wide=false
    private func layoutPhone(_ horizontal:Bool){
        guard horizontal != wide else{return}
        wide=horizontal
        let w=horizontal ? phoneHeight:phoneWidth, h=horizontal ? phoneWidth:phoneHeight
        let old=panel.frame, bounds=panel.screen?.visibleFrame ?? NSScreen.main!.visibleFrame
        let width=w+10, height=h+58, extra=w-phoneWidth
        let x=max(bounds.minX,min(bounds.maxX-width,old.midX-width/2))
        let y=max(bounds.minY,min(bounds.maxY-height,old.maxY-height))
        panel.setFrame(NSRect(x:x,y:y,width:width,height:height),display:true)
        screen.frame=NSRect(x:5,y:5,width:w,height:h)
        screen.start=nil
        screen.overlay?.removeFromSuperlayer()
        placeholder.frame=NSRect(x:18,y:h/2-45,width:width-36,height:90)
        mic.setFrameOrigin(NSPoint(x:9,y:h+14))
        bar.frame=NSRect(x:44,y:h+6,width:86+extra,height:51)
        headline.frame.size.width=74+extra;sub.frame.size.width=82+extra
        homeButton.setFrameOrigin(NSPoint(x:130+extra,y:h+16))
        appsButton.setFrameOrigin(NSPoint(x:161+extra,y:h+16))
        quit.setFrameOrigin(NSPoint(x:193+extra,y:h+16))
        progress.setFrameOrigin(NSPoint(x:15,y:h+6))
        composer.setFrameOrigin(NSPoint(x:9+extra/2,y:h-124))
        review.setFrameOrigin(NSPoint(x:9+extra/2,y:12))
    }
    func applicationDidFinishLaunching(_ notification:Notification){
        signal(SIGPIPE,SIG_IGN)
        let bounds=NSScreen.main?.visibleFrame ?? NSRect(x:0,y:0,width:1200,height:800)
        let frame=NSRect(x:bounds.maxX-size.width-24,y:bounds.midY-size.height/2,width:size.width,height:size.height)
        panel=FloatPanel(contentRect:frame,styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false)
        panel.title="iphone-use";panel.isFloatingPanel=true;panel.level = .floating
        panel.collectionBehavior=[.canJoinAllSpaces,.fullScreenAuxiliary,.ignoresCycle]
        panel.hidesOnDeactivate=false;panel.isReleasedWhenClosed=false;panel.isOpaque=false
        panel.backgroundColor = .clear;panel.hasShadow=true;panel.isMovableByWindowBackground=false
        panel.setFrameAutosaveName("iPhoneUsePanel")
        panel.setContentSize(size)
        let root=NSView(frame:NSRect(origin:.zero,size:size))
        panel.contentView=root
        roundBox(root,ink,25)
        root.layer?.borderWidth=0.8;root.layer?.borderColor=NSColor.white.withAlphaComponent(0.20).cgColor
        screen.frame=NSRect(x:5,y:5,width:phoneWidth,height:phoneHeight)
        screen.imageScaling = .scaleProportionallyUpOrDown
        roundBox(screen,.black,27)
        screen.gestureHandler={ [weak self] a,b,held in self?.gesture(a,b,held) }
        screen.didScroll={ [weak self] dir in self?.command("Input.scroll",["direction":dir]) }
        screen.setAccessibilityLabel("Live iPhone screen")
        screen.toolTip="Click to tap · Hold to long-press · Hold and drag to move an icon"
        root.addSubview(screen)
        placeholder.frame=NSRect(x:18,y:phoneHeight/2-45,width:size.width-36,height:90)
        placeholder.alignment = .center;placeholder.maximumNumberOfLines=5;placeholder.lineBreakMode = .byWordWrapping
        root.addSubview(placeholder)
        let y=phoneHeight+14
        mic.frame=NSRect(x:9,y:y,width:34,height:34)
        mic.focusRingType = .none
        mic.isBordered=false;mic.title="";mic.imagePosition = .imageOnly;mic.imageScaling = .scaleNone
        mic.toolTip="Click to listen continuously. Speak again to steer. Hold for one instruction. Click Stop to finish."
        mic.setAccessibilityLabel("Microphone")
        mic.down={ [weak self] in self?.press() };mic.up={ [weak self] t in self?.release(t) }
        mic.target=self;mic.action=#selector(toggle)
        let menu=NSMenu()
        for (title,selector) in [("Ask Codex with text…",#selector(typeCommand)),("Home Screen",#selector(home)),("App Switcher",#selector(switcher)),("Rotate Screen",#selector(rotateScreen)),("Test voice with App Store sample",#selector(sample)),("Forget session context",#selector(forgetSession)),("Quit iphone-use",#selector(exitApp))] {
            let item=NSMenuItem(title:title,action:selector,keyEquivalent:"")
            item.target=self;menu.addItem(item)
        }
        let sharing=NSMenuItem(title:"Let Codex request screen images",action:#selector(toggleImages(_:)),keyEquivalent:"")
        sharing.state=shareWhenNeeded ? .on:.off
        sharing.target=self
        sharing.toolTip="For voice or typed requests, Codex can receive a full iPhone screenshot, including notifications."
        menu.insertItem(sharing,at:1)
        mic.menu=menu
        root.addSubview(mic)
        bar.frame=NSRect(x:44,y:phoneHeight+6,width:86,height:51)
        dot.frame=NSRect(x:5,y:29,width:5,height:5)
        bar.addSubview(dot)
        headline.frame=NSRect(x:12,y:24,width:74,height:17)
        sub.frame=NSRect(x:4,y:10,width:82,height:15)
        bar.addSubview(headline);bar.addSubview(sub)
        bar.clicked={ [weak self] in self?.typeCommand() }
        bar.toolTip="Click to ask Codex with text · Drag to move"
        root.addSubview(bar)
        func toolbar(_ b:NSButton,_ icon:String,_ title:String,_ x:CGFloat,_ selector:Selector){
            b.frame=NSRect(x:x,y:y+2,width:29,height:30)
            b.isBordered=false;b.focusRingType = .none;b.imagePosition = .imageOnly
            b.image=NSImage(systemSymbolName:icon,accessibilityDescription:title)?.withSymbolConfiguration(.init(pointSize:14,weight:.medium))
            b.contentTintColor = .white;b.target=self;b.action=selector
            b.setAccessibilityLabel(title);b.toolTip=title
            roundBox(b,NSColor.white.withAlphaComponent(0.075),10)
            root.addSubview(b)
        }
        toolbar(homeButton,"square.grid.2x2","Home Screen",130,#selector(home))
        toolbar(appsButton,"rectangle.on.rectangle","App Switcher",161,#selector(switcher))
        button(quit,"Quit",NSRect(x:193,y:y+2,width:36,height:30),#selector(exitApp),root)
        quit.focusRingType = .none
        meter.frame=NSRect(x:12,y:phoneHeight+10,width:0,height:2)
        roundBox(meter,.systemTeal,1)
        root.addSubview(meter)
        voice.level={ [weak self] value in
            guard let self else{return}
            let w=value==0 ? 0:max(value*28,self.meter.frame.width*0.85)
            self.meter.frame.size.width=w
            self.meter.setFrameOrigin(NSPoint(x:26-w/2,y:self.screen.frame.height+10))
        }
        progress.frame=NSRect(x:15,y:phoneHeight+6,width:0,height:2)
        roundBox(progress,.systemTeal,1)
        root.addSubview(progress)
        quit.toolTip="Quit iphone-use completely (⌘Q)"
        composer.frame=NSRect(x:9,y:phoneHeight-124,width:size.width-18,height:125)
        imageAnswer.frame=NSRect(x:12,y:16,width:size.width-24,height:104)
        imageAnswer.maximumNumberOfLines=6
        imageAnswer.alignment = .center
        imageAnswer.lineBreakMode = .byWordWrapping
        imageAnswer.drawsBackground=true;imageAnswer.backgroundColor=ink
        roundBox(imageAnswer,ink,12)
        imageAnswer.isHidden=true;root.addSubview(imageAnswer)
        hint.frame=NSRect(x:10,y:99,width:180,height:18)
        composer.addSubview(hint)
        roundBox(composer,ink,15)
        history.frame=NSRect(x:10,y:48,width:composer.frame.width-20,height:43)
        history.maximumNumberOfLines=3;history.lineBreakMode = .byWordWrapping
        composer.addSubview(history)
        field.frame=NSRect(x:9,y:10,width:composer.frame.width-18,height:30)
        field.font = .systemFont(ofSize:13);field.placeholderString="e.g. Open Maps"
        field.bezelStyle = .roundedBezel;field.focusRingType = .none
        field.target=self;field.action=#selector(submit);field.delegate=self
        composer.addSubview(field);root.addSubview(composer);composer.isHidden=true
        review.frame=NSRect(x:9,y:12,width:size.width-18,height:215)
        roundBox(review,ink,17)
        detail.frame=NSRect(x:12,y:51,width:review.frame.width-24,height:154)
        detail.maximumNumberOfLines=10;detail.lineBreakMode = .byWordWrapping
        review.addSubview(detail)
        button(cancel,"Cancel",NSRect(x:10,y:10,width:85,height:32),#selector(refuse),review)
        button(allow,"Confirm",NSRect(x:101,y:10,width:107,height:32),#selector(accept),review,blue)
        root.addSubview(review);review.isHidden=true
        voice.began={ [weak self] in
            guard let self, self.voice.handsFree else{return}
            if self.pending != 0 && self.voiceTurn && self.reviewID.isEmpty {
                self.steering=true
                self.bridge.send("Control.steer")
            }
        }
        voice.discard={ [weak self] in
            guard let self else{return}
            if self.draftID != 0 {self.bridge.send("Voice.discard")}
            self.draftID=0;self.draft=""
        }
        voice.preview={ [weak self] data,id in
            guard let self else{return}
            self.draftID=id
            self.bridge.send("Voice.preview",["ticket":id,"wav":data.base64EncodedString()])
        }
        voice.clip={ [weak self] data in
            guard let self else{return}
            self.draftID=0;self.draft=""
            let args:Object=["wav":data.base64EncodedString(),"ticket":self.voice.finalTicket]
            if self.available {self.command("Agent.voice",args)}
            else if self.steering && self.voice.handsFree {self.replacement=args}
            else if self.ready {self.note("Phone busy")}
        }
        voice.changed={ [weak self] in self?.render() }
        voice.pause={ [weak self] fraction in
            guard let self else{return}
            self.progress.frame.size.width=(self.screen.frame.width-20)*fraction
        }
        voice.denied={ [weak self] error in self?.note(error) }
        bridge.received={ [weak self] obj in self?.receive(obj) }
        bridge.ended={ [weak self] in
            guard let self else{return}
            if self.ending {NSApp.reply(toApplicationShouldTerminate:true);return}
            self.ready=false;self.voice.handsFree=false;self.voice.stop()
            if !self.blocked {self.offline="Controller stopped. Quit and reopen iphone-use."}
            self.render()
        }
        keyMonitor=NSEvent.addLocalMonitorForEvents(matching:[.keyDown,.keyUp]){[weak self] e in
            guard let self else{return e}
            if e.type == .keyDown && e.modifierFlags.contains(.command){
                switch e.charactersIgnoringModifiers {
                case "q","w":self.exitApp();return nil
                case "l":self.typeCommand();return nil
                case "1":self.home();return nil
                case "2":self.switcher();return nil
                case "3":self.rotateScreen();return nil
                default:break
                }
            }
            if e.keyCode==53 && e.type == .keyDown {self.stop();return nil}
            if e.keyCode==49 && self.composer.isHidden && self.review.isHidden {
                if e.type == .keyDown && !e.isARepeat {self.press()}
                if e.type == .keyUp {self.release(1)}
                return nil
            }
            return e
        }
        Timer.scheduledTimer(withTimeInterval:0.4,repeats:true){[weak self] _ in
            guard let self,self.ready,self.screen.image != nil,Date().timeIntervalSince(self.lastFrame)>1.8 else{return}
            self.screen.image=nil
            self.placeholder.stringValue="Refreshing video…"
            self.placeholder.isHidden=false
        }
        render();panel.orderFrontRegardless()
        do{try bridge.start()}catch{offline="Node 24 is unavailable. Check your installation.";render()}
    }
    func button(_ b:NSButton,_ title:String,_ frame:NSRect,_ sel:Selector,_ container:NSView,_ bg:NSColor=NSColor.white.withAlphaComponent(0.095)){
        b.frame=frame;b.title=title;b.isBordered=false;b.font = .systemFont(ofSize:11.5,weight:.medium);b.contentTintColor = .white
        b.attributedTitle=NSAttributedString(string:title,attributes:[.foregroundColor:NSColor.white,.font:NSFont.systemFont(ofSize:11.5,weight:.medium)])
        b.target=self;b.action=sel;roundBox(b,bg,10);container.addSubview(b)
    }
    func applicationShouldHandleReopen(_ sender:NSApplication,hasVisibleWindows flag:Bool)->Bool{panel.orderFrontRegardless();return true}
    func applicationShouldTerminate(_ sender:NSApplication)->NSApplication.TerminateReply{
        if ending || !bridge.task.isRunning {return .terminateNow}
        ending=true;panel.orderOut(nil);voice.handsFree=false;voice.stop()
        bridge.send("quit")
        DispatchQueue.main.asyncAfter(deadline:.now()+5){ [weak self] in
            if self?.bridge.task.isRunning==true {self?.bridge.task.terminate()}
            NSApp.reply(toApplicationShouldTerminate:true)
        }
        return .terminateLater
    }
    @objc func exitApp(){NSApp.terminate(nil)}
    @objc func toggleImages(_ sender:NSMenuItem){
        let wasOn=shareWhenNeeded
        UserDefaults.standard.set(wasOn,forKey:"disableScreenImages")
        sender.state=shareWhenNeeded ? .on:.off
        if wasOn && (busy || pending != 0) {stop()}
        imageAnswer.isHidden=true
    }
    @objc func typeCommand(){
        imageAnswer.isHidden=true
        guard review.isHidden else{return}
        if !composer.isHidden {composer.isHidden=true;panel.makeFirstResponder(nil);return}
        if voice.listening || voice.handsFree {voice.handsFree=false;voice.held=false;voice.stop()}
        history.stringValue=lastVoice.isEmpty ? (last.isEmpty ? "Tell Codex what to do on your iPhone. Press Return to run.":last):lastVoice
        history.toolTip=history.stringValue
        composer.isHidden=false;panel.makeKeyAndOrderFront(nil);panel.makeFirstResponder(field)
    }
    @objc func submit(){
        let text=field.stringValue.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !text.isEmpty && available else{return}
        field.stringValue="";composer.isHidden=true;panel.makeFirstResponder(nil)
        command("Agent.run",["text":text])
    }
    var available:Bool {ready && !busy && pending==0 && reviewID.isEmpty}
    func gesture(_ a:NSPoint,_ b:NSPoint,_ held:Bool){
        guard available && Date().timeIntervalSince(lastFrame)<2.5 else{return}
        guard let image=screen.image,(image.size.width>image.size.height)==(deviceSize.width>deviceSize.height) else{note("Rotating…");return}
        func x(_ p:NSPoint)->Int{min(Int(deviceSize.width)-1,Int(p.x/screen.frame.width*deviceSize.width))}
        func y(_ p:NSPoint)->Int{min(Int(deviceSize.height)-1,Int((1-p.y/screen.frame.height)*deviceSize.height))}
        if hypot(a.x-b.x,a.y-b.y)<4 {command(held ? "Input.longPress":"Input.tap",["x":x(a),"y":y(a)])}
        else{command(held ? "Input.holdDrag":"Input.drag",["fromX":x(a),"fromY":y(a),"toX":x(b),"toY":y(b)])}
    }
    @objc func rotateScreen(){
        command("Input.gesture",["name":deviceSize.width>deviceSize.height ? "portrait":"landscape"])
    }
    @objc func home(){command("Device.home")}
    @objc func switcher(){command("Device.appSwitcher")}
    @objc func forgetSession(){
        guard !busy && pending==0 && reviewID.isEmpty else{return}
        imageAnswer.stringValue="";imageAnswer.toolTip=nil;imageAnswer.isHidden=true
        voice.held=false;heldMic=false;voice.handsFree=false;voice.stop()
        composer.isHidden=true;field.stringValue="";history.stringValue="";history.toolTip=nil
        lastVoice="";last="";transcript="";message=""
        count+=1;pending=count
        bridge.send("Session.clear",[:],pending)
    }
    @objc func sample(){
        guard available && !voice.listening && !voice.requesting else{return}
        if let url=Bundle.main.url(forResource:"sample",withExtension:"wav"),let data=try? Data(contentsOf:url){
            voice.handsFree=false
            voice.receiveSample(data)
        }
    }
    @objc func toggle(){press();release(0)}
    func press(){
        if busy || pending != 0 || voice.listening || voice.handsFree || voice.requesting {heldMic=false;stop();return}
        guard ready else{render();return}
        composer.isHidden=true;message="";transcript="";heldMic=true;voice.held=true;voice.start()
    }
    func release(_ duration:Double){
        guard heldMic else{return}
        heldMic=false;voice.held=false
        guard voice.requesting || voice.listening else{return}
        if duration<0.42 || voice.requesting {voice.handsFree=true;render()}
        else {voice.handsFree=false;voice.finish()}
    }
    func stop(){
        steering=false;replacement=nil
        composer.isHidden=true;heldMic=false;voice.handsFree=false;voice.held=false;voice.stop()
        if busy || pending != 0 || !reviewID.isEmpty {bridge.send("Control.stop")}
        note("Stopped")
    }
    func command(_ method:String,_ params:Object=[:]){
        guard available else{return}
        imageAnswer.isHidden=true
        voiceTurn=method=="Agent.voice"
        steering=false
        if voice.listening && !voiceTurn {voice.stop()}
        composer.isHidden=true
        count+=1;pending=count;message="";transcript=params["text"] as? String ?? ""
        phase=method=="Agent.voice" ? "Transcribing":"Working"
        var args=params
        if voiceTurn || method=="Agent.run" {args["allowVision"]=shareWhenNeeded}
        render();bridge.send(method,args,pending)
    }
    @objc func refuse(){confirm(false)}
    @objc func accept(){confirm(true)}
    func confirm(_ ok:Bool){
        bridge.send("Control.confirm",["id":reviewID,"allow":ok])
        review.isHidden=true
    }
    func note(_ s:String,short:String?=nil){
        message=short ?? s
        last=transcript.isEmpty ? s:transcript+"\n"+s
        if !transcript.isEmpty {lastVoice=last}
        subTimer?.invalidate()
        subTimer=Timer.scheduledTimer(withTimeInterval:7,repeats:false){ [weak self] _ in self?.message="";self?.render()}
        render()
    }
    func receive(_ o:Object){
        guard !ending else{return}
        if let id=o["preview"] as? Int {
            if id==draftID && voice.listening {draft=o["text"] as? String ?? "";render()}
            return
        }
        if let data=o["image"] as? Data {
            if ready,let img=NSImage(data:data),img.isValid {
                layoutPhone(img.size.width>img.size.height)
                screen.image=img;screen.needsDisplay=true
                lastFrame=Date();placeholder.isHidden=true
            }
            return
        }
        if let fatal=o["fatal"] as? String {blocked=true;offline=fatal;render();return}
        if let status=o["status"] as? Object {
            if let rect=status["size"] as? Object,let w=rect["width"] as? Double,let h=rect["height"] as? Double,w>0,h>0 {
                deviceSize=NSSize(width:w,height:h)
            }
            let locked=status["locked"] as? Bool == true
            ready=status["connection"] as? String == "Connected" && !locked
            if !ready {
                steering=false;replacement=nil
                let e=status["error"] as? String ?? ""
                offline=locked ? "Unlock your iPhone":(e.isEmpty ? "Connecting over USB…":e)
                voice.handsFree=false
                if voice.listening || voice.requesting {voice.stop()}
            }
            busy=status["busy"] as? Bool ?? false
            phase=status["phase"] as? String ?? ""
            if let t=status["transcript"] as? String,!t.isEmpty {transcript=t}
            if let r=status["review"] as? Object,let id=r["id"] as? String {
                composer.isHidden=true
                let action=r["action"] as? String ?? ""
                let context=[r["app"],r["destination"],r["nearby"]].compactMap{$0 as? String}.filter{!$0.isEmpty}.joined(separator:" · ")
                let info=[r["reason"] as? String,context].compactMap{$0}.joined(separator:"\n")
                detail.stringValue="Confirm this action\n"+action+"\n"+info
                detail.toolTip=detail.stringValue
                reviewID=id;review.isHidden=false
                let height=(detail.stringValue as NSString).boundingRect(with:NSSize(width:detail.frame.width-6,height:1000),options:[.usesLineFragmentOrigin,.usesFontLeading],attributes:[.font:detail.font!]).height
                allow.isEnabled=height<=detail.frame.height-3
                if !allow.isEnabled {detail.stringValue="Action too long to review here. Cancel and use a shorter instruction."}
            }else{review.isHidden=true;reviewID=""}
            if voice.listening && (!review.isHidden || (busy && pending==0)) {voice.stop()}
            if !busy && pending==0 && voice.shouldResume(ready:ready,blocked:ending || !composer.isHidden || !review.isHidden) {voice.start()}
            render()
        }
        if let id=o["id"] as? Int,id==pending && pending != 0 {
            pending=0;busy=false;phase="";reviewID="";review.isHidden=true
            let wasVoice=voiceTurn
            voiceTurn=false
            if steering && voice.handsFree {
                steering=false;message="";transcript=""
                if let args=replacement {replacement=nil;command("Agent.voice",args)}
                render();return
            }
            if let r=o["result"] as? Object {
                if r["cleared"] as? Bool == true {note("Forgot history");last="";return}
                if let t=r["transcript"] as? String {transcript=t}
                if let answer=r["screenAnswer"] as? String, ready {
                    note(answer,short:"Screen reply")
                    lastVoice=answer
                    imageAnswer.stringValue=answer;imageAnswer.toolTip=answer;imageAnswer.isHidden=false
                    imageTimer?.invalidate()
                    imageTimer=Timer.scheduledTimer(withTimeInterval:12,repeats:false){[weak self] _ in self?.imageAnswer.isHidden=true}
                    if voice.shouldResume(ready:ready,blocked:ending || !composer.isHidden || !review.isHidden) {voice.start()}
                    render();return
                }
                let rows=r["results"] as? [Object] ?? []
                let ok=r["verified"] as? Bool == true
                let title=rows.last?["action"] as? String ?? "Done"
                let compact = title.hasPrefix("Tap ") ? "Tapped" : (title.hasPrefix("Drag ") ? "Dragged" : (title.hasPrefix("Type ") ? "Typed" : title.replacingOccurrences(of:"Open ",with:"")))
                let closing=title.hasPrefix("Close ")
                let label=closing ? title.replacingOccurrences(of:"Close ",with:"Closed "):compact
                let answer=rows.last?["answer"] as? String
                let mismatch=(rows.last?["detail"] as? String)?.hasPrefix("Display mismatch")==true
                note(ok ? "✓ "+(answer ?? label):(mismatch ? "Mismatch":(closing ? "Check cards":"Check screen")))
                if !transcript.isEmpty {
                    let summary=rows.compactMap{ row -> String? in
                        guard let action=row["action"] as? String else{return nil}
                        return action=="Inspect screen" ? (row["detail"] as? String ?? action):action
                    }.joined(separator:" · ")
                    lastVoice=transcript+"\n"+(ok ? "✓ "+summary:(rows.last?["detail"] as? String ?? "Check screen"))
                }
            }else{
                let partial=o["partial"] as? Object
                if let t=partial?["transcript"] as? String {transcript=t}
                let error=o["error"] as? String ?? "Command failed"
                if o["stopped"] as? Bool == true {voice.handsFree=false}
                let stage=partial?["phase"] as? String ?? ""
                note(error,short:Voice.notice(error,stage))
                if wasVoice {lastVoice=last}
            }
            if voice.shouldResume(ready:ready,blocked:ending || !composer.isHidden || !review.isHidden) {voice.start()}
        }
    }
    func render(){
        guard panel != nil else{return}
        let active=busy || pending != 0 || voice.listening || voice.requesting
        let icon=active ? "stop.fill":"mic.fill"
        let config=NSImage.SymbolConfiguration(pointSize:15,weight:.medium)
        mic.image=NSImage(systemSymbolName:icon,accessibilityDescription:active ? "Stop":"Start voice")?.withSymbolConfiguration(config)
        mic.contentTintColor = .white
        mic.setAccessibilityLabel(active ? "Stop":"Start voice")
        roundBox(mic,active ? .systemRed:(ready ? blue:.darkGray),17)
        roundBox(dot,ready ? (voice.listening ? .systemRed:.systemGreen):.systemOrange,3)
        let short=["Checking screen":"Checking","Review on Mac":"Confirm","Transcribing":"Dictating","Opening app":"Opening","Finding app":"Finding","Connecting":"Connecting"]
        headline.stringValue=voice.requesting ? "Mic access":(voice.listening ? "Listening":(!phase.isEmpty ? (short[phase] ?? phase):"iphone-use"))
        homeButton.isEnabled=available
        appsButton.isEnabled=available
        if !voice.listening {progress.frame.size.width=0}
        let idle=message.isEmpty ? "Ask Codex ›":message
        sub.stringValue=ready ? (active ? (!transcript.isEmpty && !voice.listening ? transcript:(voice.listening ? (voice.held ? "Release to run":(message.isEmpty ? "Click to stop":message)):"Click to stop")):idle):offline
        if voice.listening && ready {
            if voice.speaking && !voice.held {
                headline.stringValue=steering ? "Steering":"Hearing you"
                sub.stringValue=draft.isEmpty ? "Listening…":draft
            }else if pending != 0 {
                headline.stringValue=short[phase] ?? phase
                sub.stringValue=transcript.isEmpty ? "Talk to steer":transcript
            }
        }
        bar.toolTip=(last.isEmpty ? "GPT-6.2 Sol · Personal":last)+"\nClick to ask Codex with text · Drag to move"
        placeholder.stringValue=ready ? (lastFrame == .distantPast ? "Starting video…":"Refreshing video…"):offline
        if !ready {screen.image=nil;imageAnswer.isHidden=true}
        placeholder.isHidden=screen.image != nil
    }
}
let application=NSApplication.shared
let delegate=App()
application.setActivationPolicy(.accessory)
application.delegate=delegate
application.run()
