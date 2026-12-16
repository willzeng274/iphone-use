import AppKit

let dst = URL(fileURLWithPath: CommandLine.arguments[1])
for scale in [1, 2] {
    for base in [16, 32, 128, 256, 512] {
        let size = base * scale
        let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8,
            samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
            bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        let g = NSGraphicsContext(bitmapImageRep: rep)!
        NSGraphicsContext.current = g
        g.cgContext.scaleBy(x: CGFloat(size) / 1024, y: CGFloat(size) / 1024)
        let squircle = NSBezierPath(
            roundedRect: NSRect(x: 66, y: 66, width: 892, height: 892), xRadius: 204, yRadius: 204)
        let grad = NSGradient(
            starting: NSColor(srgbRed: 0.07, green: 0.16, blue: 0.85, alpha: 1),
            ending: NSColor(srgbRed: 0.22, green: 0.63, blue: 1, alpha: 1))!
        grad.draw(in: squircle, angle: 70)
        NSColor.white.set()
        let phone = NSBezierPath(
            roundedRect: NSRect(x: 306, y: 174, width: 412, height: 676), xRadius: 96, yRadius: 96)
        phone.lineWidth = 49
        phone.stroke()
        NSBezierPath(
            roundedRect: NSRect(x: 456, y: 755, width: 112, height: 29), xRadius: 15, yRadius: 15
        ).fill()
        for (i, h) in [87, 180, 308, 145, 68].enumerated() {
            NSBezierPath(
                roundedRect: NSRect(
                    x: CGFloat(346 + i * 72), y: CGFloat(504 - h / 2), width: 44, height: CGFloat(h)
                ), xRadius: 22, yRadius: 22
            ).fill()
        }
        NSGraphicsContext.restoreGraphicsState()
        let name = "icon_\(base)x\(base)" + (scale == 2 ? "@2x" : "") + ".png"
        try rep.representation(using: .png, properties: [:])!.write(
            to: dst.appendingPathComponent(name))
    }
}
