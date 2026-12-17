import UIKit

// Tauri supplies its TaoUIViewController on the main thread. Tao registers these
// two writable properties at runtime and notifies UIKit when they change.
@MainActor
@_cdecl("yunshu_ios_set_fullscreen")
public func yunshuIOSSetFullscreen(_ raw: UnsafeMutableRawPointer?, _ enabled: Int32) -> Int32 {
    guard let raw else { return 0 }
    let controller = Unmanaged<UIViewController>.fromOpaque(raw).takeUnretainedValue()
    let hidden = enabled != 0
    if controller.responds(to: NSSelectorFromString("setPrefersStatusBarHidden:")) {
        controller.setValue(hidden, forKey: "prefersStatusBarHidden")
    }
    if controller.responds(to: NSSelectorFromString("setPrefersHomeIndicatorAutoHidden:")) {
        controller.setValue(hidden, forKey: "prefersHomeIndicatorAutoHidden")
    }
    return controller.prefersStatusBarHidden == hidden && controller.prefersHomeIndicatorAutoHidden == hidden ? 1 : 0
}

@MainActor
@_cdecl("yunshu_ios_rotate_session")
public func yunshuIOSRotateSession(_ raw: UnsafeMutableRawPointer?) {
    guard let raw else { return }
    let controller = Unmanaged<UIViewController>.fromOpaque(raw).takeUnretainedValue()
    guard let scene = controller.viewIfLoaded?.window?.windowScene else { return }
    let target: UIInterfaceOrientationMask = scene.interfaceOrientation.isPortrait ? .landscape : .portrait
    scene.requestGeometryUpdate(.iOS(interfaceOrientations: target))
}
