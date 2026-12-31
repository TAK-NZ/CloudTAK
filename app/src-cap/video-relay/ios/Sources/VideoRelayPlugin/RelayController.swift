import CoreLocation
import Foundation
import Relay

/**
 * Runs the Go relay and keeps the app running while it does. There is one for the app, so that a
 * relay is still reported after the web view was replaced.
 *
 * iOS suspends an app in the background unless it has a reason to run. CloudTAK's is its location
 * background mode, so a location session is held for as long as the relay runs.
 */
final class RelayController: NSObject, CLLocationManagerDelegate {
    static let shared = RelayController()

    /// Go's runtime for iOS starts with the app, and changes the working directory to the app
    /// bundle when it does. Capacitor resolves the web app's files against the working directory
    /// (ionic-team/capacitor#6974), so the web view would stay blank. Asking Go for anything waits
    /// until it has started, after which the directory is put back to where iOS had it.
    static func restoreWorkingDirectory() {
        _ = RelayStatus()
        FileManager.default.changeCurrentDirectoryPath("/")
    }

    /// Receives the status once a second while the relay runs
    var onStatus: (([String: Any]) -> Void)?

    private let queue = DispatchQueue(label: "io.cloudtak.app.video-relay")
    private var timer: DispatchSourceTimer?
    private var manager: CLLocationManager?
    /// Whether the relay goes on with the app in the background
    private var background = false

    func start(source: String, destination: String, markerUrl: String, token: String,
               completion: @escaping (Error?) -> Void) {
        queue.async {
            RelayStop()
            var error: NSError?
            if !RelayStart(source, destination, markerUrl, token, &error) {
                self.finish()
                completion(error)
                return
            }
            // asked for on the main thread, where CoreLocation delivers, before the first report
            self.background = DispatchQueue.main.sync { self.keepRunning() }
            self.startReports()
            completion(nil)
        }
    }

    func stop(completion: @escaping () -> Void) {
        queue.async {
            self.finish()
            completion()
        }
    }

    func setToken(_ token: String) {
        queue.async { RelaySetToken(token) }
    }

    func status(completion: @escaping ([String: Any]) -> Void) {
        queue.async { completion(self.report()) }
    }

    private func finish() {
        timer?.cancel()
        timer = nil
        RelayStop()
        background = false
        DispatchQueue.main.async {
            self.manager?.stopUpdatingLocation()
            self.manager = nil
        }
    }

    private func startReports() {
        timer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now(), repeating: .seconds(1))
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            self.onStatus?(self.report())
        }
        timer.resume()
        self.timer = timer
    }

    private func report() -> [String: Any] {
        let json = Data(RelayStatus().utf8)
        var report = (try? JSONSerialization.jsonObject(with: json)) as? [String: Any] ?? ["running": false]
        if report["running"] as? Bool == true {
            report["background"] = background
        }
        return report
    }

    /// Start the location session. Returns false without location permission, which is not asked for
    /// here: the app has its own screens for that.
    private func keepRunning() -> Bool {
        let manager = self.manager ?? CLLocationManager()
        let status = manager.authorizationStatus
        guard status == .authorizedWhenInUse || status == .authorizedAlways else { return false }

        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.distanceFilter = kCLDistanceFilterNone
        manager.allowsBackgroundLocationUpdates = true
        manager.showsBackgroundLocationIndicator = true
        manager.pausesLocationUpdatesAutomatically = false
        manager.startUpdatingLocation()
        self.manager = manager
        return true
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {}

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}
}
