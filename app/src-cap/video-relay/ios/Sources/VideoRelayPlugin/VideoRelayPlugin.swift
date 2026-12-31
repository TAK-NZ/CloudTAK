import Capacitor
import Foundation

/**
 * Starts and stops the drone video relay and passes its reports to the web app. The work is in
 * ``RelayController`` and, below that, in Go.
 */
@objc(VideoRelayPlugin)
public class VideoRelayPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "VideoRelayPlugin"
    public let jsName = "VideoRelay"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isSupported", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setToken", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise)
    ]

    override public func load() {
        // without this the whole app stays blank. Plugins load before the web view does
        RelayController.restoreWorkingDirectory()
        RelayController.shared.onStatus = { [weak self] status in
            self?.notifyListeners("status", data: status)
        }
    }

    @objc func isSupported(_ call: CAPPluginCall) {
        call.resolve(["supported": true])
    }

    @objc func start(_ call: CAPPluginCall) {
        guard let source = call.getString("source"), let destination = call.getString("destination") else {
            call.reject("source and destination are required")
            return
        }
        let marker = call.getObject("marker")

        RelayController.shared.start(
            source: source,
            destination: destination,
            markerUrl: marker?["url"] as? String ?? "",
            token: marker?["token"] as? String ?? ""
        ) { error in
            if let error {
                call.reject(error.localizedDescription)
            } else {
                call.resolve()
            }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        RelayController.shared.stop { call.resolve() }
    }

    @objc func setToken(_ call: CAPPluginCall) {
        guard let token = call.getString("token") else {
            call.reject("token is required")
            return
        }
        RelayController.shared.setToken(token)
        call.resolve()
    }

    @objc func status(_ call: CAPPluginCall) {
        RelayController.shared.status { call.resolve($0) }
    }
}
