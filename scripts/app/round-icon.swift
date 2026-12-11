// Dibuja el icono de LUMINA con la forma redondeada de macOS (rejilla de Apple: 824 px de 1024, esquinas de 185 px).
// macOS 26 redondea los iconos solo; macOS 14 y anteriores necesitan la forma ya dibujada.
import AppKit
let args = CommandLine.arguments
guard args.count == 3, let source = NSImage(contentsOfFile: args[1]) else { print("uso: round-icon entrada.png salida.png"); exit(1) }
let size = 1024, inset: CGFloat = 100, side: CGFloat = 824, radius: CGFloat = 185
let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
let rect = CGRect(x: inset, y: inset + 10, width: side, height: side)
let path = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -10), blur: 22, color: NSColor.black.withAlphaComponent(0.28).cgColor)
ctx.addPath(path); ctx.setFillColor(NSColor.white.cgColor); ctx.fillPath()
ctx.restoreGState()
ctx.addPath(path); ctx.clip()
var r = CGRect(origin: .zero, size: source.size)
let cg = source.cgImage(forProposedRect: &r, context: nil, hints: nil)!
ctx.interpolationQuality = .high
ctx.draw(cg, in: rect)
let out = NSBitmapImageRep(cgImage: ctx.makeImage()!)
try! out.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: args[2]))
