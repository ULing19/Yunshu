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

let visibleText = (request.results ?? [])
    .compactMap { $0.topCandidates(1).first?.string }
    .joined(separator: " ")
let english = visibleText.lowercased()
let hasTitle = english.contains("sign in") || visibleText.contains("登录云枢")
let hasPhoneField = english.contains("mobile number") || visibleText.contains("手机号")
let hasPasswordField = english.contains("account password") || visibleText.contains("请输入登录密码")
let hasSubmitButton = english.contains("sign in") || visibleText.contains("登录")

guard hasTitle, hasPhoneField, hasPasswordField, hasSubmitButton else {
    print("Visible text: \(visibleText)")
    fail("the sign-in title and phone/password form controls are not all visible")
}

print("The iOS simulator visibly rendered the cloud-account login form.")
