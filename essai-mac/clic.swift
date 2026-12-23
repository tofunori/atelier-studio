// ESSAI TEMPORAIRE : un vrai clic de souris. clic <x> <y> [survol]
import CoreGraphics
import Foundation
let a = CommandLine.arguments
let p = CGPoint(x: Double(a[1])!, y: Double(a[2])!)
func envoie(_ t: CGEventType) { CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap); usleep(120_000) }
envoie(.mouseMoved)
if a.count < 4 { envoie(.leftMouseDown); envoie(.leftMouseUp) }
