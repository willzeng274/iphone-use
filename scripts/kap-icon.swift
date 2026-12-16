import AppKit

// Lay out the supplied transparent mark on an opaque square iOS icon canvas.
let mark = NSImage(contentsOfFile: CommandLine.arguments[1])!.cgImage(
    forProposedRect: nil, context: nil, hints: nil)!
let canvas = CGContext(
    data: nil, width: 1024, height: 1024, bitsPerComponent: 8, bytesPerRow: 0,
    space: CGColorSpace(name: CGColorSpace.sRGB)!,
    bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
canvas.interpolationQuality = .high
canvas.setFillColor(gray: 0, alpha: 1)
canvas.fill(CGRect(x: 0, y: 0, width: 1024, height: 1024))
let h: CGFloat = 1390
let w = h * CGFloat(mark.width) / CGFloat(mark.height)
canvas.draw(mark, in: CGRect(x: (1024 - w) / 2, y: (1024 - h) / 2, width: w, height: h))
let bitmap = NSBitmapImageRep(cgImage: canvas.makeImage()!)
try bitmap.representation(using: .png, properties: [:])!.write(
    to: URL(fileURLWithPath: CommandLine.arguments[2]))
