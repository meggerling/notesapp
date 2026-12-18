import SwiftUI
import UIKit

/// The web app's colours (src/ui/tokens.css), for the share sheet and the widgets.
extension Color {
    private static func pair(_ light: UInt32, _ dark: UInt32) -> Color {
        func ui(_ hex: UInt32) -> UIColor {
            UIColor(red: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255,
                    blue: CGFloat(hex & 0xff) / 255, alpha: 1)
        }
        return Color(UIColor { $0.userInterfaceStyle == .dark ? ui(dark) : ui(light) })
    }

    /// ProperNotes teal.
    static let properAccent = pair(0x2c6870, 0x6cc3c9)
    /// The editor and cards.
    static let properPaper = pair(0xfffdf8, 0x1b1913)
    static let properText = pair(0x1e1b16, 0xf1ece1)
    static let properMuted = pair(0x6b655a, 0xa79f90)
    static let properLine = pair(0xe2dacb, 0x37322a)
}
