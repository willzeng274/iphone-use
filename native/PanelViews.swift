import AppKit

let blue = NSColor(srgbRed: 0.19, green: 0.43, blue: 1, alpha: 1)
let ink = NSColor(srgbRed: 0.078, green: 0.089, blue: 0.112, alpha: 1)
let muted = NSColor(srgbRed: 0.71, green: 0.74, blue: 0.8, alpha: 1)
let phoneWidth = PanelLayout.defaultWidth
let phoneHeight: CGFloat = 491
let size = NSSize(width: phoneWidth + 10, height: phoneHeight + 58)

func roundBox(_ v: NSView, _ color: NSColor, _ radius: CGFloat) {
    v.wantsLayer = true
    v.layer?.backgroundColor = color.cgColor
    v.layer?.cornerRadius = radius
    v.layer?.cornerCurve = .continuous
    v.layer?.masksToBounds = true
}
func label(_ s: String, _ f: CGFloat, _ weight: NSFont.Weight = .regular, _ color: NSColor = .white)
    -> NSTextField
{
    let l = NSTextField(labelWithString: s)
    l.textColor = color
    l.font = .systemFont(ofSize: f, weight: weight)
    l.lineBreakMode = .byTruncatingTail
    l.maximumNumberOfLines = 1
    return l
}
final class FloatPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
    override func close() { NSApp.terminate(nil) }
    override func performClose(_ sender: Any?) { NSApp.terminate(nil) }
}
final class TitleStrip: NSView {
    var clicked: () -> Void = {}
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }
    override func mouseDown(with event: NSEvent) {
        let origin = NSEvent.mouseLocation
        window?.performDrag(with: event)
        let p = NSEvent.mouseLocation
        if hypot(p.x - origin.x, p.y - origin.y) < 3 { clicked() }
    }
}
final class Mic: NSButton {
    var down: () -> Void = {}
    var up: (Double) -> Void = { _ in }
    var when = 0.0
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        when = event.timestamp
        down()
    }
    override func mouseUp(with event: NSEvent) {
        if when > 0 { up(event.timestamp - when) }
        when = 0
    }
    override func performClick(_ sender: Any?) {
        down()
        up(0)
    }
}
final class Phone: NSImageView {
    var start: NSPoint?
    var began: TimeInterval = 0
    var gestureHandler: (NSPoint, NSPoint, Bool) -> Void = { _, _, _ in }
    var didScroll: (String) -> Void = { _ in }
    var lastScroll: TimeInterval = 0
    var overlay: CAShapeLayer?
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override var mouseDownCanMoveWindow: Bool { false }
    func location(_ event: NSEvent) -> NSPoint {
        let p = convert(event.locationInWindow, from: nil)
        return NSPoint(
            x: min(bounds.width - 1, max(0, p.x)), y: min(bounds.height - 1, max(0, p.y)))
    }
    override func mouseDown(with event: NSEvent) {
        guard image != nil else { return }
        start = location(event)
        began = event.timestamp
        let oval = CAShapeLayer()
        oval.fillColor = blue.withAlphaComponent(0.35).cgColor
        oval.strokeColor = NSColor.white.cgColor
        oval.lineWidth = 1.5
        overlay = oval
        layer?.addSublayer(oval)
        mouseDragged(with: event)
    }
    override func mouseDragged(with event: NSEvent) {
        let p = location(event)
        overlay?.path = CGPath(
            ellipseIn: NSRect(x: p.x - 10, y: p.y - 10, width: 20, height: 20), transform: nil)
    }
    override func mouseUp(with event: NSEvent) {
        overlay?.removeFromSuperlayer()
        overlay = nil
        if let a = start { gestureHandler(a, location(event), event.timestamp - began >= 0.55) }
        start = nil
    }
    override func scrollWheel(with event: NSEvent) {
        if event.timestamp - lastScroll > 0.8 && abs(event.scrollingDeltaY) > 1
            && event.momentumPhase.isEmpty
        {
            lastScroll = event.timestamp
            didScroll(event.scrollingDeltaY < 0 ? "down" : "up")
        }
    }
}
