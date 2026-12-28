import SwiftUI

struct ThinkingEffortLevel {
    let label: String
    let value: Double?
    init(_ effort: String) {
        switch effort.lowercased() {
        case "none": label = "Aucun"; value = 0
        case "minimal": label = "Min."; value = 0.08
        case "low": label = "Faible"; value = 0.2
        case "medium": label = "Moyen"; value = 0.45
        case "high": label = "Élevé"; value = 0.7
        case "xhigh": label = "Très élevé"; value = 0.85
        case "max": label = "Max"; value = 0.95
        case "ultra": label = "Ultra"; value = 1
        case "", "auto": label = "Auto"; value = nil
        default: label = effort; value = nil
        }
    }
}
