import Foundation
import Vision

func fail(_ message: String) -> Never {
    fputs("iOS login-screen verification failed: \(message)\n", stderr)
    exit(1)
}

guard CommandLine.arguments.count == 2 else {
    fail("expected a simulator screenshot path")
}

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
request.recognitionLanguages = ["en-US", "zh-Hans"]
do {
    try VNImageRequestHandler(url: URL(fileURLWithPath: CommandLine.arguments[1])).perform([request])
} catch {
    fail("could not recognize text from the simulator screen")
}

let observations = request.results ?? []
let visibleText = observations
    .compactMap { $0.topCandidates(1).first?.string }
    .joined(separator: " ")
let english = visibleText.lowercased()
let hasTitle = english.contains("sign in") || visibleText.contains("登录云枢")
let hasPhoneField =
    english.contains("phone number") || english.contains("mobile number") || visibleText.contains("手机号")
let hasPasswordField = english.contains("account password") || visibleText.contains("请输入登录密码")
// OCR returns normalized coordinates with the origin at the lower left. Require a
// separate sign-in label below the title so the title itself cannot satisfy the
// submit-button assertion.
let hasSubmitButton = observations.contains { observation in
    guard let candidate = observation.topCandidates(1).first else { return false }
    let text = candidate.string.lowercased()
    let isSubmitLabel = text.contains("sign in") || text == "登录"
    return isSubmitLabel && observation.boundingBox.midY < 0.55
}

guard hasTitle, hasPhoneField, hasPasswordField, hasSubmitButton else {
    print("Visible text: \(visibleText)")
    fail("the sign-in title and phone/password form controls are not all visible")
}

print("The iOS simulator visibly rendered the cloud-account login form.")
