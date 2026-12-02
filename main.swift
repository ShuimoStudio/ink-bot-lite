// InkRelay Desktop (macOS)
//
// ui/        the panel (index.html, style.css, app.js) — ink-wash look shared with Recovery Anything
// content.js taken unchanged from the Chrome extension; it runs inside the hidden
//            Google AI Mode page and reads the reply
// This file: the window, the hidden Google page, the bridge between them,
//            reading aloud (macOS voice, HeyGen via OpenRouter, Gemini TTS),
//            Markdown import/export and settings (API keys go to the Keychain).

import AppKit
import AVFoundation
import MediaPlayer
import IOKit.ps
import NaturalLanguage
import Security
import UniformTypeIdentifiers
import WebKit

func aiModeURL(_ query: String?) -> URL {
    var c = URLComponents(string: "https://www.google.com/search")!
    var items = [URLQueryItem(name: "udm", value: "50"),
                 URLQueryItem(name: "hl", value: "en")]   // content.js matches English page labels
    if let q = query, !q.isEmpty { items.append(URLQueryItem(name: "q", value: q)) }
    c.queryItems = items
    return c.url!
}

/// Google page side: gives content.js the `chrome.runtime` and `chrome.storage.local` it expects.
let workerShim = """
(function () {
  const post = (m) => window.webkit.messageHandlers.ink.postMessage(m);
  window.chrome = {
    runtime: {
      id: "inkrelay-desktop",
      sendMessage: (msg) => { try { post({ kind: "runtime", msg: msg }); } catch (e) {} return Promise.resolve(); },
      onMessage: { addListener: function () {} }
    },
    storage: {
      local: {
        get: (key, cb) => { post({ kind: "storageGet", key: key }).then((v) => { const o = {}; if (v != null) o[key] = v; if (cb) cb(o); }).catch(() => { if (cb) cb({}); }); },
        set: (obj) => post({ kind: "storageSet", obj: obj }),
        remove: (key) => { post({ kind: "storageRemove", key: key }); }
      }
    }
  };
})();
"""

/// Desktop-only replacement for content.js's text extractor (the extension's file is not changed).
/// The original reads innerText of a detached copy, which loses line breaks between blocks
/// ("…digital.comWould you like…"). Here the copy is briefly laid out off-screen under <html>
/// (outside <body>, so content.js's own observer does not fire) to get real line breaks.
let lineBreakFix = """
extractCleanTextWithLinks = function (root) {
  const clone = root.cloneNode(true);
  // drop what the page does not actually show (collapsed source lists, hidden panels)
  const live = root.querySelectorAll("*");
  const copy = clone.querySelectorAll("*");
  const hidden = [];
  for (let i = 0; i < live.length && i < copy.length; i++) {
    const t = live[i].tagName;
    if (t === "BR" || t === "WBR") continue;
    const cs = getComputedStyle(live[i]);
    if (cs.display === "contents") continue;   // wrappers with no box of their own are not hidden
    if (cs.display === "none" || cs.visibility === "hidden" ||
        (cs.overflow === "hidden" && live[i].clientHeight === 0 && live[i].scrollHeight > 0)) hidden.push(copy[i]);
  }
  hidden.forEach((el) => el.remove());
  // page controls are not part of the answer ("Try without personalization", Copy, Share, feedback...)
  clone.querySelectorAll("button, [role=button], [role=menu], [role=menuitem], [role=toolbar], [role=tooltip], [role=dialog], [role=switch], [role=tab]").forEach((el) => el.remove());
  clone.querySelectorAll("script, style, noscript, svg, template, header, nav, footer").forEach((el) => el.remove());
  Array.from(clone.querySelectorAll("a[href]")).forEach((a) => {
    const realUrl = cleanGoogleRedirectUrl(a.getAttribute("href"));
    const label = (a.innerText || a.textContent || "").trim();
    if (realUrl && realUrl.startsWith("http")) {
      const display = label && label !== realUrl ? "[" + label + "](" + realUrl + ")" : realUrl;
      a.replaceWith(document.createTextNode(" " + display + " "));
    }
  });
  const box = document.createElement("div");
  box.setAttribute("aria-hidden", "true");
  box.style.cssText = "position:fixed;left:-100000px;top:0;width:" + Math.max(600, root.clientWidth || 800) + "px;";
  box.appendChild(clone);
  document.documentElement.appendChild(box);
  const text = box.innerText || clone.textContent || "";
  box.remove();
  return text;
};
"""

/// Speed: content.js re-read the whole page on every DOM change while Google typed (hundreds of
/// full passes per answer). Here reads are spaced at least 250 ms apart, and the moment Google shows
/// its feedback buttons (its own "finished" signal) one last read is made and AI_REPLY_DONE is sent,
/// so Cyrabit does not have to wait for a quiet spell. Images that load later are still picked up.
let doneWatch = """
window.__perf = { n: 0, ms: 0, max: 0 };
(function () {
  const inner = scrape;
  let timer = null, last = 0, done = false;
  function run() {
    timer = null; last = performance.now();
    const t = last;
    try { inner(); } finally {
      const d = performance.now() - t;
      __perf.n++; __perf.ms += d; if (d > __perf.max) __perf.max = d;
    }
  }
  scrape = function () {
    if (done) { grabImg(document.querySelector("main, [role='main']") || document.body); return; }
    if (document.querySelector('[aria-label="Good response"], [aria-label="Bad response"]')) {
      done = true;
      if (timer) { clearTimeout(timer); timer = null; }
      run();
      try { chrome.runtime.sendMessage({ type: "AI_REPLY_DONE", perf: __perf }); } catch (e) {}
      return;
    }
    const wait = 250 - (performance.now() - last);
    if (wait <= 0) run(); else if (!timer) timer = setTimeout(run, wait);
  };
})();
"""

/// Desktop override of content.js grabImg. A page in WKWebView cannot fetch googleusercontent.com
/// images across origins (the extension could), so the app downloads them instead.
let imageFix = """
grabImg = async function (container) {
  const skip = /gstatic\\.com|googlelogo|favicon|\\/logos?\\//;
  const imgs = Array.from(container.querySelectorAll("img")).filter((i) =>
    i.src && i.complete && !capturedUrls.has(i.src) && !skip.test(i.src) &&
    i.naturalWidth >= 400 && i.naturalHeight >= 300);
  for (const img of imgs) {
    const src = img.src;
    capturedUrls.add(src);
    try {
      if (src.startsWith("data:") || src.startsWith("blob:") || new URL(src).origin === location.origin) {
        const blob = await (await fetch(src)).blob();
        if (blob.size < 5000) continue;
        const dataUrl = await new Promise((ok) => { const r = new FileReader(); r.onloadend = () => ok(r.result); r.readAsDataURL(blob); });
        window.webkit.messageHandlers.ink.postMessage({ kind: "imageData", dataUrl });
      } else {
        window.webkit.messageHandlers.ink.postMessage({ kind: "fetchImage", url: src });
      }
    } catch (e) { capturedUrls.delete(src); }
  }
};
"""

// MARK: - Busic Player library

/// Side A: the Default Playlist, downloaded into ~/Music/Busic Player/Default Playlist.
/// Side B: "My Music", the files, folders and playlists you add (kept where they are; only a list is saved).
enum BusicLibrary {
    static let audioExts: Set<String> = ["m4a", "mp3", "aac", "wav", "aif", "aiff", "flac", "caf", "mp4", "m4b"]
    static let playlistExts: Set<String> = ["m3u", "m3u8", "pls", "xspf"]
    /// Where the Default Playlist comes from. Today a folder; later a web address with a manifest.json.
    /// Empty by default; set it with: defaults write com.inkrelay.desktop busicSource "/path/or/https://…/"
    static let defaultSource = ""

    static var root: URL {
        let u = FileManager.default.urls(for: .musicDirectory, in: .userDomainMask)[0].appendingPathComponent("Busic Player", isDirectory: true)
        try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
        return u
    }
    static var defaultDir: URL {
        let u = root.appendingPathComponent("Default Playlist", isDirectory: true)
        try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
        return u
    }
    static var myMusicFile: URL { root.appendingPathComponent("my-music.json") }

    static func title(_ u: URL) -> String { u.deletingPathExtension().lastPathComponent }
    static func isAudio(_ u: URL) -> Bool { audioExts.contains(u.pathExtension.lowercased()) }

    static func defaultTracks() -> [URL] {
        let items = (try? FileManager.default.contentsOfDirectory(at: defaultDir, includingPropertiesForKeys: nil)) ?? []
        return items.filter(isAudio).sorted { $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending }
    }
    static func myMusic() -> [String] {
        (try? JSONSerialization.jsonObject(with: Data(contentsOf: myMusicFile))) as? [String] ?? []
    }

    static func library() -> [String: Any] {
        func entry(_ id: String, _ u: URL) -> [String: Any] {
            let m = info(u)
            var e: [String: Any] = ["id": id, "title": m.title ?? title(u), "cover": m.art != nil || folderCover(u.deletingLastPathComponent()) != nil]
            if let a = m.artist ?? folderInfo(u.deletingLastPathComponent())["artist"] { e["artist"] = a }
            return e
        }
        let a = defaultTracks().map { entry("d:" + $0.lastPathComponent, $0) }
        let b = myMusic().enumerated().map { entry("m:\($0.offset)", URL(fileURLWithPath: $0.element)) }
        return ["sides": [["name": "Default Playlist", "tracks": a], ["name": "My Music", "tracks": b]]]
    }

    /// Title, artist and artwork stored inside the song file (read once, then remembered).
    private static var infoCache: [String: (title: String?, artist: String?, art: Data?)] = [:]
    private static let infoLock = NSLock()
    static func info(_ u: URL) -> (title: String?, artist: String?, art: Data?) {
        infoLock.lock(); defer { infoLock.unlock() }
        if let c = infoCache[u.path] { return c }
        var t: String?, a: String?, art: Data?
        for item in AVURLAsset(url: u).commonMetadata {
            switch item.commonKey {
            case .commonKeyTitle?: t = item.stringValue
            case .commonKeyArtist?: a = item.stringValue
            case .commonKeyArtwork?: art = item.dataValue
            default: break
            }
        }
        let r = (t?.isEmpty == false ? t : nil, a?.isEmpty == false ? a : nil, art)
        infoCache[u.path] = r
        return r
    }
    /// A folder can describe its songs with album.json ({"artist": "...", "album": "..."}) and a cover image.
    static func folderInfo(_ dir: URL) -> [String: String] {
        (try? JSONSerialization.jsonObject(with: Data(contentsOf: dir.appendingPathComponent("album.json")))) as? [String: String] ?? [:]
    }
    static func folderCover(_ dir: URL) -> URL? {
        for n in ["cover.jpg", "cover.jpeg", "cover.png", "folder.jpg", "folder.png", "Cover.jpg", "Folder.jpg"] {
            let u = dir.appendingPathComponent(n)
            if FileManager.default.fileExists(atPath: u.path) { return u }
        }
        return nil
    }
    static func cover(for id: String) -> (Data, String)? {
        guard let f = file(for: id) else { return nil }
        if let art = info(f).art { return (art, art.starts(with: [0x89, 0x50]) ? "image/png" : "image/jpeg") }
        if let c = folderCover(f.deletingLastPathComponent()), let d = try? Data(contentsOf: c) {
            return (d, c.pathExtension.lowercased() == "png" ? "image/png" : "image/jpeg")
        }
        return nil
    }

    static func file(for id: String) -> URL? {
        if id.hasPrefix("d:") {
            let name = String(id.dropFirst(2))
            guard !name.contains("/") else { return nil }
            let u = defaultDir.appendingPathComponent(name)
            return FileManager.default.fileExists(atPath: u.path) ? u : nil
        }
        if id.hasPrefix("m:"), let i = Int(id.dropFirst(2)) {
            let list = myMusic()
            guard i >= 0, i < list.count else { return nil }
            let u = URL(fileURLWithPath: list[i])
            return FileManager.default.fileExists(atPath: u.path) ? u : nil
        }
        return nil
    }

    static func mime(_ u: URL) -> String {
        switch u.pathExtension.lowercased() {
        case "mp3": return "audio/mpeg"
        case "wav": return "audio/wav"
        case "aif", "aiff": return "audio/aiff"
        case "flac": return "audio/flac"
        case "aac": return "audio/aac"
        case "caf": return "audio/x-caf"
        default: return "audio/mp4"
        }
    }

    /// Adds audio files, whole folders (with subfolders) and playlist files to My Music.
    /// Returns how many songs were added and how many entries could not be used (web links, missing files).
    /// Side B holds one folder or playlist at a time: what you add now replaces what was there
    /// (if nothing in it can be played, the old list stays).
    static func add(_ urls: [URL]) -> (added: Int, skipped: Int) {
        var list: [String] = []
        var known = Set<String>()
        var added = 0, skipped = 0
        func take(_ u: URL) {
            let p = u.standardizedFileURL.path
            guard isAudio(u) else { return }
            guard FileManager.default.fileExists(atPath: p) else { skipped += 1; return }
            if known.insert(p).inserted { list.append(p); added += 1 }
        }
        for u in urls {
            var isDir: ObjCBool = false
            FileManager.default.fileExists(atPath: u.path, isDirectory: &isDir)
            if isDir.boolValue {
                let e = FileManager.default.enumerator(at: u, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles])
                var found: [URL] = []
                while let f = e?.nextObject() as? URL { if isAudio(f) { found.append(f) } }
                found.sorted { $0.path.localizedStandardCompare($1.path) == .orderedAscending }.forEach(take)
            } else if playlistExts.contains(u.pathExtension.lowercased()) {
                let (entries, bad) = readPlaylist(u)
                skipped += bad
                entries.forEach(take)
            } else {
                take(u)
            }
        }
        if !list.isEmpty, let d = try? JSONSerialization.data(withJSONObject: list) { try? d.write(to: myMusicFile, options: .atomic) }
        return (added, skipped)
    }

    /// M3U / M3U8 / PLS / XSPF. Only entries that point to files on this Mac can be played;
    /// web links (streaming services) are counted as skipped.
    static func readPlaylist(_ u: URL) -> ([URL], Int) {
        guard let raw = (try? String(contentsOf: u, encoding: .utf8)) ?? (try? String(contentsOf: u, encoding: .isoLatin1)) else { return ([], 0) }
        let base = u.deletingLastPathComponent()
        var refs: [String] = []
        switch u.pathExtension.lowercased() {
        case "pls":
            for line in raw.components(separatedBy: .newlines) {
                let t = line.trimmingCharacters(in: .whitespaces)
                if t.lowercased().hasPrefix("file"), let eq = t.firstIndex(of: "=") { refs.append(String(t[t.index(after: eq)...])) }
            }
        case "xspf":
            let pattern = try! NSRegularExpression(pattern: "<location>(.*?)</location>", options: [.dotMatchesLineSeparators])
            for m in pattern.matches(in: raw, range: NSRange(raw.startIndex..., in: raw)) {
                if let r = Range(m.range(at: 1), in: raw) {
                    refs.append(String(raw[r]).replacingOccurrences(of: "&amp;", with: "&").trimmingCharacters(in: .whitespacesAndNewlines))
                }
            }
        default: // m3u, m3u8
            for line in raw.components(separatedBy: .newlines) {
                let t = line.trimmingCharacters(in: .whitespaces)
                if !t.isEmpty && !t.hasPrefix("#") { refs.append(t) }
            }
        }
        var out: [URL] = []
        var bad = 0
        for r in refs {
            if r.hasPrefix("http://") || r.hasPrefix("https://") { bad += 1; continue }
            var f: URL
            if r.hasPrefix("file://") {
                // properly encoded file URLs, and hand-written ones with plain spaces
                var rest = String(r.dropFirst(7))
                if rest.hasPrefix("localhost/") { rest = String(rest.dropFirst(9)) }
                f = URL(fileURLWithPath: rest.removingPercentEncoding ?? rest)
            }
            else if r.hasPrefix("/") { f = URL(fileURLWithPath: r) }
            else { f = base.appendingPathComponent(r.replacingOccurrences(of: "\\", with: "/")) }
            f = f.standardizedFileURL
            if FileManager.default.fileExists(atPath: f.path) { out.append(f) } else { bad += 1 }
        }
        return (out, bad)
    }

    /// Songs from the web: a pasted link (or several) to audio files, to an M3U / PLS / XSPF playlist,
    /// or to a page that links to audio files. The songs are downloaded into ~/Music/Busic Player/Web Music
    /// and added to My Music. Streaming services (Spotify, NetEase, QQ Music, Apple Music, YouTube…) protect
    /// their songs, so their links are counted separately and not downloaded.
    static let streamingHosts = ["spotify.", "music.163.", "163cn.", "y.qq.", "qq.com", "music.apple.", "youtube.", "youtu.be",
                                 "soundcloud.", "kugou.", "kuwo.", "tidal.", "deezer.", "music.amazon.", "bilibili.", "ximalaya."]
    static var webDir: URL {
        let u = root.appendingPathComponent("Web Music", isDirectory: true)
        try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
        return u
    }
    static func addWeb(_ text: String, progress: @escaping (String) -> Void,
                       done: @escaping (_ added: Int, _ skipped: Int, _ streaming: Int, _ first: Int) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            let conf = URLSessionConfiguration.ephemeral
            conf.timeoutIntervalForRequest = 20
            conf.timeoutIntervalForResource = 240          // a live radio stream never ends: give up after 4 minutes
            conf.httpAdditionalHeaders = ["User-Agent": "Mozilla/5.0 (Macintosh) BusicPlayer/1.0"]
            let session = URLSession(configuration: conf)
            func get(_ u: URL) -> (Data, String)? {
                var out: (Data, String)?
                let sem = DispatchSemaphore(value: 0)
                session.dataTask(with: u) { d, r, _ in
                    if let d, let h = r as? HTTPURLResponse, (200..<300).contains(h.statusCode) {
                        out = (d, (h.value(forHTTPHeaderField: "Content-Type") ?? "").lowercased())
                    }
                    sem.signal()
                }.resume()
                sem.wait()
                return out
            }
            let det = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
            let links = (det?.matches(in: text, range: NSRange(text.startIndex..., in: text)) ?? [])
                .compactMap { $0.url }.filter { $0.scheme == "http" || $0.scheme == "https" }
            var audio: [URL] = [], skipped = 0, streaming = 0
            func isStreaming(_ u: URL) -> Bool { let h = (u.host ?? "").lowercased(); return streamingHosts.contains { h.contains($0) } }
            func isPlaylist(_ u: URL, _ type: String) -> Bool {
                playlistExts.contains(u.pathExtension.lowercased()) || type.contains("mpegurl") || type.contains("scpls") || type.contains("xspf")
            }
            func refs(in body: String, base: URL, html: Bool) -> [URL] {
                var found: [URL] = []
                if html {
                    let re = try! NSRegularExpression(pattern: "(?:href|src)\\s*=\\s*[\"']([^\"']+)[\"']", options: [.caseInsensitive])
                    for mm in re.matches(in: body, range: NSRange(body.startIndex..., in: body)) {
                        if let r = Range(mm.range(at: 1), in: body), let u = URL(string: String(body[r]).replacingOccurrences(of: "&amp;", with: "&"), relativeTo: base)?.absoluteURL,
                           isAudio(u) { found.append(u) }
                    }
                } else {
                    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("busic-web." + (base.pathExtension.isEmpty ? "m3u" : base.pathExtension))
                    try? body.write(to: tmp, atomically: true, encoding: .utf8)
                    var lines: [String] = []
                    for line in body.components(separatedBy: .newlines) {
                        let t = line.trimmingCharacters(in: .whitespaces)
                        if t.lowercased().hasPrefix("file"), let eq = t.firstIndex(of: "=") { lines.append(String(t[t.index(after: eq)...])) }
                        else if !t.isEmpty && !t.hasPrefix("#") && !t.hasPrefix("[") && !t.hasPrefix("<") { lines.append(t) }
                    }
                    let re = try! NSRegularExpression(pattern: "<location>(.*?)</location>", options: [.dotMatchesLineSeparators])
                    for mm in re.matches(in: body, range: NSRange(body.startIndex..., in: body)) {
                        if let r = Range(mm.range(at: 1), in: body) { lines.append(String(body[r]).replacingOccurrences(of: "&amp;", with: "&")) }
                    }
                    for l in lines { if let u = URL(string: l.trimmingCharacters(in: .whitespacesAndNewlines), relativeTo: base)?.absoluteURL, u.scheme?.hasPrefix("http") == true { found.append(u) } }
                }
                return found
            }
            // 1. work out which audio files the links point to
            for (i, link) in links.enumerated() {
                if isStreaming(link) { streaming += 1; continue }
                if isAudio(link) { audio.append(link); continue }
                DispatchQueue.main.async { progress("READ \(i + 1)/\(links.count)") }
                guard let got = get(link) else { skipped += 1; continue }
                let (data, type) = got
                if type.hasPrefix("audio/") && !isPlaylist(link, type) {
                    audio.append(link); continue
                }
                let body = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .isoLatin1) ?? ""
                let found = refs(in: body, base: link, html: !isPlaylist(link, type) && (type.contains("html") || body.lowercased().contains("<html")))
                    .filter { !isStreaming($0) }
                if found.isEmpty { skipped += 1 } else { audio.append(contentsOf: found.prefix(300)) }
            }
            // 2. download them
            var saved: [URL] = []
            var seen = Set<String>()
            let fm = FileManager.default
            for (i, u) in audio.enumerated() where seen.insert(u.absoluteString).inserted {
                DispatchQueue.main.async { progress("GET \(i + 1)/\(audio.count)") }
                var name = (u.lastPathComponent.removingPercentEncoding ?? u.lastPathComponent)
                    .replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
                if !isAudio(URL(fileURLWithPath: name)) { name += ".mp3" }
                let target = webDir.appendingPathComponent(name)
                if fm.fileExists(atPath: target.path) { saved.append(target); continue }
                guard let got = get(u), got.0.count > 2048, !got.1.contains("html") else { skipped += 1; continue }
                let data = got.0
                if (try? data.write(to: target, options: .atomic)) != nil { saved.append(target) } else { skipped += 1 }
            }
            let before = myMusic()
            let r = add(saved)
            // where the first of these songs sits in My Music (to start playing it)
            let list = myMusic()
            let first = saved.first.flatMap { s in list.firstIndex(of: s.standardizedFileURL.path) } ?? before.count
            DispatchQueue.main.async { done(r.added, skipped, streaming, saved.isEmpty ? -1 : first) }
        }
    }

    /// Saves every song of a side (A = Default Playlist, B = the playlist or web songs now loaded) as .m4a
    /// into a folder you choose. Songs that are already .m4a are copied; others are converted (AAC).
    static func export(side: Int, to dir: URL, progress: @escaping (Int, Int) -> Void, done: @escaping (Int, Int) -> Void) {
        let files: [URL] = side == 0 ? defaultTracks() : myMusic().map { URL(fileURLWithPath: $0) }.filter { FileManager.default.fileExists(atPath: $0.path) }
        DispatchQueue.global(qos: .userInitiated).async {
            var ok = 0, failed = 0
            let fm = FileManager.default
            for (i, f) in files.enumerated() {
                DispatchQueue.main.async { progress(i + 1, files.count) }
                var target = dir.appendingPathComponent(f.deletingPathExtension().lastPathComponent).appendingPathExtension("m4a")
                var n = 2
                while fm.fileExists(atPath: target.path) {
                    target = dir.appendingPathComponent(f.deletingPathExtension().lastPathComponent + " \(n)").appendingPathExtension("m4a"); n += 1
                }
                if f.pathExtension.lowercased() == "m4a" {
                    if (try? fm.copyItem(at: f, to: target)) != nil { ok += 1 } else { failed += 1 }
                    continue
                }
                guard let ex = AVAssetExportSession(asset: AVURLAsset(url: f), presetName: AVAssetExportPresetAppleM4A) else { failed += 1; continue }
                ex.outputURL = target
                ex.outputFileType = .m4a
                let sem = DispatchSemaphore(value: 0)
                ex.exportAsynchronously { sem.signal() }
                sem.wait()
                if ex.status == .completed { ok += 1 } else { failed += 1; try? fm.removeItem(at: target) }
            }
            DispatchQueue.main.async { done(ok, failed) }
        }
    }

    /// Brings the local copy of the Default Playlist up to date with its source: new and changed songs
    /// are copied in, songs removed from the source are removed here. Works with a folder now and
    /// with a web address later (a manifest.json listing the files: {"tracks":[{"file":"x.m4a","size":123}]}).
    static func sync(progress: @escaping (Int, Int) -> Void, done: @escaping (Int, String?) -> Void) {
        let source = UserDefaults.standard.string(forKey: "busicSource") ?? defaultSource
        if source.isEmpty { done(0, "No Default Playlist is set up yet. Add your own music to side B."); return }
        DispatchQueue.global(qos: .userInitiated).async {
            let dest = defaultDir
            let fm = FileManager.default
            var wanted: [(name: String, size: Int, fetch: () -> Data?)] = []
            if source.hasPrefix("http://") || source.hasPrefix("https://") {
                guard let base = URL(string: source.hasSuffix("/") ? source : source + "/"),
                      let m = try? Data(contentsOf: base.appendingPathComponent("manifest.json")),
                      let obj = try? JSONSerialization.jsonObject(with: m) as? [String: Any],
                      let list = obj["tracks"] as? [[String: Any]] else {
                    done(0, "Could not reach the Default Playlist online."); return
                }
                for t in list {
                    guard let name = t["file"] as? String, !name.contains("/") else { continue }
                    let size = t["size"] as? Int ?? -1
                    wanted.append((name, size, { try? Data(contentsOf: base.appendingPathComponent(name)) }))
                }
            } else {
                let src = URL(fileURLWithPath: source)
                guard let items = try? fm.contentsOfDirectory(at: src, includingPropertiesForKeys: [.fileSizeKey]) else {
                    done(0, "The Default Playlist source is not available (is the drive connected?)."); return
                }
                for f in items where isAudio(f) {
                    let size = (try? f.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? -1
                    wanted.append((f.lastPathComponent, size, { try? Data(contentsOf: f) }))
                }
            }
            // the folder's description and cover travel with the songs
            if !(source.hasPrefix("http://") || source.hasPrefix("https://")) {
                let src = URL(fileURLWithPath: source)
                for n in ["album.json", "cover.jpg", "cover.jpeg", "cover.png", "folder.jpg", "folder.png"] {
                    let f = src.appendingPathComponent(n)
                    if let d = try? Data(contentsOf: f) { try? d.write(to: dest.appendingPathComponent(n), options: .atomic) }
                }
            }
            let names = Set(wanted.map { $0.name })
            for old in defaultTracks() where !names.contains(old.lastPathComponent) { try? fm.removeItem(at: old) }
            var changed = 0
            for (i, w) in wanted.enumerated() {
                DispatchQueue.main.async { progress(i + 1, wanted.count) }
                let target = dest.appendingPathComponent(w.name)
                let have = (try? target.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? nil
                if let have, have == w.size { continue }
                if let d = w.fetch() { try? d.write(to: target, options: .atomic); changed += 1 }
            }
            done(changed, nil)
        }
    }
}

// MARK: - Busic Player: battery and recording

enum Power {
    /// This Mac's battery charge; a Mac without a battery reports 100.
    static func battery() -> [String: Any] {
        guard let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue(),
              let list = IOPSCopyPowerSourcesList(info)?.takeRetainedValue() as? [CFTypeRef] else { return ["pct": 100, "battery": false] }
        for ps in list {
            guard let d = IOPSGetPowerSourceDescription(info, ps)?.takeUnretainedValue() as? [String: Any],
                  (d[kIOPSTypeKey] as? String) == kIOPSInternalBatteryType,
                  let cur = d[kIOPSCurrentCapacityKey] as? Int, let max = d[kIOPSMaxCapacityKey] as? Int, max > 0 else { continue }
            return ["pct": Swift.min(100, cur * 100 / max), "charging": d[kIOPSIsChargingKey] as? Bool ?? false, "battery": true]
        }
        return ["pct": 100, "battery": false]
    }
}

/// The REC key: records from the Mac's default microphone (macOS asks first) until STOP is pressed.
/// Saved straight to the Desktop as .m4a, named by date: 12-11-2026_v1.m4a, _v2, _v3 ...
final class Recorder {
    static let shared = Recorder()
    private var rec: AVAudioRecorder?
    private var url: URL?

    func start(_ done: @escaping (Bool) -> Void) {
        AVCaptureDevice.requestAccess(for: .audio) { granted in
            DispatchQueue.main.async {
                guard granted else { done(false); return }
                let dir = FileManager.default.urls(for: .desktopDirectory, in: .userDomainMask)[0]
                let f = DateFormatter(); f.dateFormat = "dd-MM-yyyy"
                let day = f.string(from: Date())
                var n = 1
                while FileManager.default.fileExists(atPath: dir.appendingPathComponent("\(day)_v\(n).m4a").path) { n += 1 }
                let u = dir.appendingPathComponent("\(day)_v\(n).m4a")
                let settings: [String: Any] = [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44100,
                                               AVNumberOfChannelsKey: 1, AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue]
                guard let r = try? AVAudioRecorder(url: u, settings: settings), r.record() else { done(false); return }
                self.rec = r; self.url = u
                done(true)
            }
        }
    }

    func stop() -> URL? {
        guard let r = rec else { return nil }
        r.stop(); rec = nil
        return url
    }
}

// MARK: - Keychain (API keys)

/// API keys for the cloud voices. Kept in a private file (only your Mac account can read it), not in
/// the keychain: the keychain ties access to the app's signature, and this self-built app gets a new
/// signature on every rebuild, so macOS asked for the login password again and again.
enum Keychain {
    static let service = "com.inkrelay.desktop"   // old keychain entries, read once to move them over
    private static var cache: [String: String]?
    private static let lock = NSLock()

    private static var file: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Cyrabit Agent", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true,
                                                 attributes: [.posixPermissions: 0o700])
        return dir.appendingPathComponent("keys.json")
    }

    private static func load() -> [String: String] {
        if let c = cache { return c }
        let c = (try? JSONSerialization.jsonObject(with: Data(contentsOf: file))) as? [String: String] ?? [:]
        cache = c
        return c
    }

    private static func save(_ c: [String: String]) {
        cache = c
        guard let d = try? JSONSerialization.data(withJSONObject: c) else { return }
        try? d.write(to: file, options: .atomic)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    }

    /// Whether a key is stored, or an old keychain entry is waiting to be moved. Never asks for a password.
    static func has(_ account: String) -> Bool {
        lock.lock(); defer { lock.unlock() }
        if load()[account] != nil { return true }
        return UserDefaults.standard.bool(forKey: "legacyKey." + account) && !UserDefaults.standard.bool(forKey: "movedKey." + account)
    }

    /// The key. Only used when a cloud voice actually speaks, never on the main thread.
    static func get(_ account: String) -> String? {
        lock.lock(); defer { lock.unlock() }
        if let v = load()[account] { return v }
        // one-time move from the old keychain entry (this may ask for the password one last time)
        guard !UserDefaults.standard.bool(forKey: "movedKey." + account) else { return nil }
        UserDefaults.standard.set(true, forKey: "movedKey." + account)
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                kSecAttrService as String: service,
                                kSecAttrAccount as String: account,
                                kSecReturnData as String: true,
                                kSecMatchLimit as String: kSecMatchLimitOne]
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data,
              let v = String(data: d, encoding: .utf8), !v.isEmpty else { return nil }
        var c = load(); c[account] = v; save(c)
        return v
    }

    static func set(_ account: String, _ value: String) {
        lock.lock(); defer { lock.unlock() }
        var c = load()
        c[account] = value.isEmpty ? nil : value
        save(c)
        UserDefaults.standard.set(true, forKey: "movedKey." + account)   // the old entry is no longer used
    }
}

// MARK: - settings

struct Settings {
    static let defaults: [String: Any] = [
        "engine": "system", "voiceEn": "", "voiceZh": "", "voiceHeygen": "gareth", "voiceGemini": "Kore",
        "rate": 1.0, "autoRead": false, "highlight": true, "fontSize": 16, "fontFamily": "system",
        "appearance": "",    // "" follows the Mac, or "light" / "dark"
        "temperature": 100,  // 100 = Google's full answer; lower = Cyrabit asks for less, in a calmer voice
        "forcePro": true,
        "pinned": false,
        "aiPrompt": "",      // the user's own style for answers (up to 500 characters)     // window fixed in place and in front of everything    // silently ask AI Mode for Gemini 2.5 Pro with every question
    ]

    static func all() -> [String: Any] {
        var out = defaults
        let d = UserDefaults.standard
        for k in defaults.keys { if let v = d.object(forKey: "s." + k) { out[k] = v } }
        return out
    }

    static func save(_ s: [String: Any]) {
        let d = UserDefaults.standard
        for k in defaults.keys { if let v = s[k] { d.set(v, forKey: "s." + k) } }
    }

    static func string(_ k: String) -> String { all()[k] as? String ?? defaults[k] as? String ?? "" }
    static func bool(_ k: String) -> Bool { all()[k] as? Bool ?? defaults[k] as? Bool ?? false }
    static func double(_ k: String) -> Double { (all()[k] as? NSNumber)?.doubleValue ?? 1.0 }
}

// MARK: - reading aloud

final class Speaker: NSObject, AVSpeechSynthesizerDelegate, NSSpeechSynthesizerDelegate, AVAudioPlayerDelegate {
    var send: ([String: Any]) -> Void = { _ in }
    var onFinish: () -> Void = {}
    var printRanges = false

    private let synth = AVSpeechSynthesizer()
    private var id: String?
    private var text: NSString = ""
    private var token = 0

    // cloud playback
    private var chunks: [NSRange] = []
    private var audio: [Int: Data] = [:]
    private var requested = Set<Int>()
    private var playing = -1
    private var player: AVAudioPlayer?
    private var engineName = ""

    // macOS voices: one segment at a time, read either with a chosen voice (AVSpeechSynthesizer)
    // or with the Mac's system voice (NSSpeechSynthesizer with no voice set). The system voice is
    // set in System Settings > Accessibility > Spoken Content, which is where a Siri voice can be chosen.
    private var segments: [(text: String, lang: String, offset: Int)] = []
    private var segIndex = 0
    private var segOffset = 0
    private var currentUtterance: AVSpeechUtterance?
    private var ns: NSSpeechSynthesizer?

    /// Name of the Mac's current system voice (Spoken Content).
    static func systemVoiceName() -> String {
        let v = NSSpeechSynthesizer.defaultVoice
        let attrs = NSSpeechSynthesizer.attributes(forVoice: v)
        return attrs[.name] as? String ?? v.rawValue
    }

    override init() {
        super.init()
        synth.delegate = self
    }

    // ---- voices

    static func systemVoices(prefix: String) -> [[String: String]] {
        AVSpeechSynthesisVoice.speechVoices()
            .filter { $0.language.lowercased().hasPrefix(prefix) }
            .sorted { ($0.quality.rawValue, $0.name) > ($1.quality.rawValue, $1.name) }
            .map { v in
                let q: String
                switch v.quality {
                case .premium: q = "Premium"
                case .enhanced: q = "Enhanced"
                default: q = ""
                }
                return ["id": v.identifier, "name": "\(v.name) (\(v.language))", "quality": q]
            }
    }

    private func bestVoice(for lang: String) -> AVSpeechSynthesisVoice? {
        let key = lang.hasPrefix("zh") ? "voiceZh" : "voiceEn"
        let chosen = Settings.string(key)
        if !chosen.isEmpty, lang.hasPrefix("zh") || lang.hasPrefix("en"),
           let v = AVSpeechSynthesisVoice(identifier: chosen) { return v }
        let list = AVSpeechSynthesisVoice.speechVoices().filter { $0.language.lowercased().hasPrefix(lang) }
        let preferredRegion = lang == "en" ? "en-US" : (lang == "zh" ? "zh-CN" : "")
        return list.max { a, b in
            let ra = (a.quality.rawValue, a.language == preferredRegion ? 1 : 0)
            let rb = (b.quality.rawValue, b.language == preferredRegion ? 1 : 0)
            return ra < rb
        } ?? AVSpeechSynthesisVoice(language: lang)
    }

    private func language(of s: String) -> String {
        let r = NLLanguageRecognizer()
        r.processString(s)
        let code = r.dominantLanguage?.rawValue ?? "en"
        return code.hasPrefix("zh") ? "zh" : String(code.prefix(2))
    }

    // ---- control

    func speak(id: String, text: String) {
        stop(notify: true)
        token += 1
        self.id = id
        self.text = text as NSString
        let engine = Settings.string("engine")
        switch engine {
        case "heygen" where Keychain.has("openrouter"):
            engineName = "HeyGen"
            startCloud(token)
        case "gemini" where Keychain.has("gemini"):
            engineName = "Gemini"
            startCloud(token)
        case "heygen", "gemini":
            send(["type": "TTS_NOTICE", "action": "settings",
                  "message": "Add an API key in Settings to use this voice. Using the macOS voice for now."])
            speakSystem(text)
        default:
            speakSystem(text)
        }
    }

    func stop(notify: Bool = true) {
        token += 1
        currentUtterance = nil
        if synth.isSpeaking { synth.stopSpeaking(at: .immediate) }
        let n = ns
        ns = nil
        n?.stopSpeaking()
        segments = []
        player?.stop()
        player = nil
        chunks = []
        audio = [:]
        requested = []
        playing = -1
        if notify, let old = id { send(["type": "TTS_STATE", "state": "stopped", "id": old]) }
        id = nil
    }

    // ---- macOS voices (word ranges come from the synthesizer)

    /// English (and languages with no voice installed) use the Mac's system voice unless a
    /// specific voice was chosen; Chinese uses a Chinese voice.
    private func usesSystemVoice(_ lang: String) -> Bool {
        if lang == "zh" { return Settings.string("voiceZh") == "spoken-content" }
        if lang != "en", AVSpeechSynthesisVoice.speechVoices().contains(where: { $0.language.hasPrefix(lang) }) {
            return false
        }
        return Settings.string("voiceEn").isEmpty
    }

    private func speakSystem(_ s: String) {
        segments = splitByLanguage(s)
        segIndex = 0
        engineName = segments.contains(where: { usesSystemVoice($0.lang) }) ? "Mac system voice" : "macOS voice"
        if let id = id { send(["type": "TTS_STATE", "state": "speaking", "id": id, "engine": engineName]) }
        nextSegment(token)
    }

    private func nextSegment(_ t: Int) {
        guard t == token else { return }
        guard segIndex < segments.count else {
            if let id = id { send(["type": "TTS_STATE", "state": "stopped", "id": id]) }
            id = nil
            onFinish()
            return
        }
        let seg = segments[segIndex]
        segIndex += 1
        segOffset = seg.offset
        let mult = Settings.double("rate")
        if usesSystemVoice(seg.lang), let n = NSSpeechSynthesizer(voice: nil) {
            if printRanges { print("system voice: \(Speaker.systemVoiceName())") }
            n.delegate = self
            if abs(mult - 1) > 0.01 { n.rate = n.rate * Float(mult) }
            ns = n
            n.startSpeaking(seg.text)
        } else {
            let u = AVSpeechUtterance(string: seg.text)
            u.voice = bestVoice(for: seg.lang)
            u.rate = min(AVSpeechUtteranceMaximumSpeechRate,
                         max(AVSpeechUtteranceMinimumSpeechRate, AVSpeechUtteranceDefaultSpeechRate * Float(mult)))
            if printRanges { print("voice: \(u.voice?.name ?? "-")") }
            currentUtterance = u
            synth.speak(u)
        }
    }

    /// Mixed replies (Chinese + English) are split by sentence so each part gets a voice
    /// for its own language. Offsets are UTF-16, like JavaScript strings.
    private func splitByLanguage(_ s: String) -> [(text: String, lang: String, offset: Int)] {
        let ns = s as NSString
        var cuts: [Int] = []
        let tok = NLTokenizer(unit: .sentence)
        tok.string = s
        tok.enumerateTokens(in: s.startIndex..<s.endIndex) { r, _ in
            let nr = NSRange(r, in: s)
            cuts.append(nr.location + nr.length)
            return true
        }
        if cuts.last != ns.length { cuts.append(ns.length) }
        var parts: [(text: String, lang: String, offset: Int)] = []
        var start = 0
        for end in cuts where end > start {
            let piece = ns.substring(with: NSRange(location: start, length: end - start))
            if piece.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                if !parts.isEmpty { parts[parts.count - 1].text += piece }
            } else {
                let han = piece.unicodeScalars.filter { (0x4E00...0x9FFF).contains($0.value) }.count
                let latin = piece.unicodeScalars.filter { ($0.value | 0x20) >= 0x61 && ($0.value | 0x20) <= 0x7A }.count
                let lang = han * 3 >= latin && han > 0 ? "zh" : language(of: piece)
                if let last = parts.last, last.lang == lang {
                    parts[parts.count - 1].text += piece
                } else {
                    parts.append((text: piece, lang: lang, offset: start))
                }
            }
            start = end
        }
        return parts
    }

    private func word(_ r: NSRange) {
        if printRanges { print("word \(segOffset + r.location) \(r.length)") }
        guard let id = id else { return }
        send(["type": "TTS_RANGE", "id": id, "start": segOffset + r.location, "length": r.length, "unit": "word"])
    }

    func speechSynthesizer(_ s: AVSpeechSynthesizer, willSpeakRangeOfSpeechString r: NSRange, utterance: AVSpeechUtterance) {
        guard utterance === currentUtterance else { return }
        word(r)
    }

    func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) {
        guard u === currentUtterance else { return }
        currentUtterance = nil
        nextSegment(token)
    }

    func speechSynthesizer(_ sender: NSSpeechSynthesizer, willSpeakWord r: NSRange, of string: String) {
        guard sender === ns else { return }
        word(r)
    }

    func speechSynthesizer(_ sender: NSSpeechSynthesizer, didFinishSpeaking finished: Bool) {
        guard sender === ns else { return }
        ns = nil
        nextSegment(token)
    }

    // ---- cloud voices: sentence chunks, fetched ahead, played in order

    private func startCloud(_ t: Int) {
        chunks = sentenceChunks(text)
        guard !chunks.isEmpty, let id = id else { return }
        send(["type": "TTS_STATE", "state": "speaking", "id": id, "engine": engineName])
        fetch(0, t)
        fetch(1, t)
    }

    private func sentenceChunks(_ s: NSString) -> [NSRange] {
        let str = s as String
        let tok = NLTokenizer(unit: .sentence)
        tok.string = str
        var out: [NSRange] = []
        var cur: NSRange?
        tok.enumerateTokens(in: str.startIndex..<str.endIndex) { r, _ in
            let nr = NSRange(r, in: str)
            let limit = out.isEmpty ? 220 : 600       // short first chunk so audio starts quickly
            if let c = cur, c.length + nr.length <= limit {
                cur = NSRange(location: c.location, length: nr.location + nr.length - c.location)
            } else {
                if let c = cur { out.append(c) }
                cur = nr
            }
            return true
        }
        if let c = cur { out.append(c) }
        return out.filter { !s.substring(with: $0).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }

    private func fetch(_ i: Int, _ t: Int) {
        guard i < chunks.count, !requested.contains(i) else { return }
        requested.insert(i)
        let piece = text.substring(with: chunks[i])
        let done: (Result<Data, Error>) -> Void = { result in
            DispatchQueue.main.async {
                guard t == self.token else { return }
                switch result {
                case .success(let wav):
                    self.audio[i] = wav
                    if self.player == nil && self.playing == i - 1 { self.play(i, t) }
                case .failure(let err):
                    self.cloudFailed(err)
                }
            }
        }
        if engineName == "HeyGen" { heygen(piece, done) } else { gemini(piece, done) }
    }

    private func play(_ i: Int, _ t: Int) {
        guard t == token, let data = audio[i] else { return }
        do {
            let p = try AVAudioPlayer(data: data)
            p.enableRate = true
            p.rate = Float(Settings.double("rate"))
            p.delegate = self
            player = p
            playing = i
            audio.removeValue(forKey: i)
            if let id = id {
                send(["type": "TTS_RANGE", "id": id, "start": chunks[i].location, "length": chunks[i].length, "unit": "sentence"])
            }
            p.play()
            fetch(i + 1, t)
            fetch(i + 2, t)
        } catch {
            cloudFailed(error)
        }
    }

    func audioPlayerDidFinishPlaying(_ p: AVAudioPlayer, successfully flag: Bool) {
        guard p === player else { return }
        player = nil
        let next = playing + 1
        if next >= chunks.count {
            if let id = id { send(["type": "TTS_STATE", "state": "stopped", "id": id]) }
            id = nil
            onFinish()
            return
        }
        if audio[next] != nil { play(next, token) }   // otherwise play() runs when the fetch lands
    }

    private func cloudFailed(_ err: Error) {
        let message = (err as? TTSError)?.message ?? err.localizedDescription
        if playing < 0 {
            // nothing heard yet: read the whole text with the macOS voice instead
            let t = text as String
            let keepId = id
            let name = engineName
            stop(notify: false)
            id = keepId
            send(["type": "TTS_NOTICE", "message": "\(name): \(message) Using the macOS voice instead."])
            speakSystem(t)
        } else {
            send(["type": "TTS_NOTICE", "message": "\(engineName) stopped: \(message)"])
            stop(notify: true)
        }
    }

    struct TTSError: Error { let message: String }

    private static func explain(_ code: Int, _ body: Data) -> TTSError {
        let detail = String(data: body.prefix(300), encoding: .utf8) ?? ""
        switch code {
        case 401, 403: return TTSError(message: "the API key was not accepted.")
        case 402: return TTSError(message: "the account needs credit for this voice.")
        case 404: return TTSError(message: "this voice model is not available.")
        case 429: return TTSError(message: "the free quota is used up for now. Try again later.")
        default: return TTSError(message: "the voice service returned \(code). \(detail)")
        }
    }

    private func heygen(_ piece: String, _ done: @escaping (Result<Data, Error>) -> Void) {
        // the key is read off the main thread: macOS may ask for the keychain password
        guard !Thread.isMainThread else {
            DispatchQueue.global(qos: .userInitiated).async { self.heygen(piece, done) }
            return
        }
        var req = URLRequest(url: URL(string: "https://openrouter.ai/api/v1/audio/speech")!)
        req.httpMethod = "POST"
        req.timeoutInterval = 30
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer " + (Keychain.get("openrouter") ?? ""), forHTTPHeaderField: "Authorization")
        req.setValue("Ink Bot Lite", forHTTPHeaderField: "X-Title")
        let body: [String: Any] = ["model": "heygen/heygen-voice-1-turbo:free", "input": piece,
                                   "voice": Settings.string("voiceHeygen"), "response_format": "pcm"]
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        URLSession.shared.dataTask(with: req) { data, resp, err in
            if let err = err { return done(.failure(err)) }
            let http = resp as? HTTPURLResponse
            let data = data ?? Data()
            guard http?.statusCode == 200, !data.isEmpty else {
                return done(.failure(Speaker.explain(http?.statusCode ?? 0, data)))
            }
            let ctype = http?.value(forHTTPHeaderField: "Content-Type") ?? ""
            done(.success(Speaker.toWav(data, contentType: ctype, defaultRate: 44100)))
        }.resume()
    }

    private func gemini(_ piece: String, _ done: @escaping (Result<Data, Error>) -> Void, model: String? = nil) {
        // the key is read off the main thread: macOS may ask for the keychain password
        guard !Thread.isMainThread else {
            DispatchQueue.global(qos: .userInitiated).async { self.gemini(piece, done, model: model) }
            return
        }
        let m = model ?? (UserDefaults.standard.string(forKey: "geminiModel") ?? "gemini-2.5-flash-preview-tts")
        var req = URLRequest(url: URL(string: "https://generativelanguage.googleapis.com/v1beta/models/\(m):generateContent")!)
        req.httpMethod = "POST"
        req.timeoutInterval = 45
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(Keychain.get("gemini") ?? "", forHTTPHeaderField: "x-goog-api-key")
        let body: [String: Any] = [
            "contents": [["parts": [["text": piece]]]],
            "generationConfig": ["responseModalities": ["AUDIO"],
                                 "speechConfig": ["voiceConfig": ["prebuiltVoiceConfig": ["voiceName": Settings.string("voiceGemini")]]]],
        ]
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        URLSession.shared.dataTask(with: req) { data, resp, err in
            if let err = err { return done(.failure(err)) }
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            let data = data ?? Data()
            if code == 404 && model == nil {
                // older preview name retired: try the newer free preview once and remember it
                UserDefaults.standard.set("gemini-3.1-flash-tts-preview", forKey: "geminiModel")
                return self.gemini(piece, done, model: "gemini-3.1-flash-tts-preview")
            }
            guard code == 200,
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let cands = json["candidates"] as? [[String: Any]],
                  let content = cands.first?["content"] as? [String: Any],
                  let parts = content["parts"] as? [[String: Any]],
                  let inline = parts.compactMap({ $0["inlineData"] as? [String: Any] }).first,
                  let b64 = inline["data"] as? String, let pcm = Data(base64Encoded: b64)
            else { return done(.failure(Speaker.explain(code, data))) }
            done(.success(Speaker.toWav(pcm, contentType: inline["mimeType"] as? String ?? "", defaultRate: 24000)))
        }.resume()
    }

    /// Raw 16-bit mono PCM -> WAV, so AVAudioPlayer can play it.
    static func toWav(_ pcm: Data, contentType: String, defaultRate: Int) -> Data {
        if pcm.starts(with: Array("RIFF".utf8)) || pcm.starts(with: [0xFF, 0xFB]) || pcm.starts(with: Array("ID3".utf8)) {
            return pcm   // already a playable container
        }
        var rate = defaultRate
        if let r = contentType.range(of: "rate=") {
            let digits = contentType[r.upperBound...].prefix { $0.isNumber }
            if let v = Int(digits) { rate = v }
        }
        var d = Data()
        func u32(_ v: Int) { var x = UInt32(v).littleEndian; d.append(Data(bytes: &x, count: 4)) }
        func u16(_ v: Int) { var x = UInt16(v).littleEndian; d.append(Data(bytes: &x, count: 2)) }
        d.append(contentsOf: Array("RIFF".utf8)); u32(36 + pcm.count)
        d.append(contentsOf: Array("WAVE".utf8))
        d.append(contentsOf: Array("fmt ".utf8)); u32(16); u16(1); u16(1); u32(rate); u32(rate * 2); u16(2); u16(16)
        d.append(contentsOf: Array("data".utf8)); u32(pcm.count)
        d.append(pcm)
        return d
    }
}

// MARK: - serves the panel's files from the app bundle (inkrelay://app/...)

final class WebFiles: NSObject, WKURLSchemeHandler {
    let root: URL
    init(root: URL) { self.root = root.standardizedFileURL }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let path = task.request.url?.path ?? "/"
        // Busic Player's covers: the song's own artwork, or its folder's cover image
        if path.hasPrefix("/cover/"), let url = task.request.url {
            let id = String(path.dropFirst("/cover/".count)).removingPercentEncoding ?? ""
            DispatchQueue.global(qos: .userInitiated).async {
                guard let (data, mime) = BusicLibrary.cover(for: id) else {
                    DispatchQueue.main.async { task.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorFileDoesNotExist)) }
                    return
                }
                let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                           headerFields: ["Content-Type": mime, "Content-Length": "\(data.count)"])!
                DispatchQueue.main.async { task.didReceive(resp); task.didReceive(data); task.didFinish() }
            }
            return
        }
        // Busic Player's songs: only files that are in its library are served
        if path.hasPrefix("/media/"), let url = task.request.url {
            let id = String(path.dropFirst("/media/".count)).removingPercentEncoding ?? ""
            DispatchQueue.global(qos: .userInitiated).async {
                guard let file = BusicLibrary.file(for: id), let data = try? Data(contentsOf: file) else {
                    DispatchQueue.main.async { task.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorFileDoesNotExist)) }
                    return
                }
                let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                           headerFields: ["Content-Type": BusicLibrary.mime(file), "Content-Length": "\(data.count)"])!
                DispatchQueue.main.async { task.didReceive(resp); task.didReceive(data); task.didFinish() }
            }
            return
        }
        let name = (path == "/" || path.isEmpty) ? "index.html" : String(path.dropFirst())
        let file = root.appendingPathComponent(name).standardizedFileURL
        guard file.path.hasPrefix(root.path), let data = try? Data(contentsOf: file), let url = task.request.url else {
            task.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorFileDoesNotExist))
            return
        }
        let types = ["html": "text/html; charset=utf-8", "css": "text/css; charset=utf-8",
                     "js": "application/javascript; charset=utf-8", "png": "image/png", "jpg": "image/jpeg", "mp3": "audio/mpeg"]
        let mime = types[file.pathExtension.lowercased()] ?? "application/octet-stream"
        let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                   headerFields: ["Content-Type": mime, "Content-Length": "\(data.count)", "Cache-Control": "no-store"])!
        task.didReceive(resp)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

// MARK: - app

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate,
                         WKScriptMessageHandlerWithReply, WKUIDelegate, WKNavigationDelegate {
    var window: NSWindow!
    var ui: WKWebView!
    var worker: WKWebView!
    var signInBar: NSView!
    var signInLabel: NSTextField!
    var signInDone: NSButton!
    var files: WebFiles!
    var storage: [String: Any] = [:]
    var signingIn = false
    var pinItem: NSMenuItem?
    var mouseTimer: Timer?
    var lastMouse = NSPoint(x: -1, y: -1)
    var popups: [NSWindow] = []
    var pointerZone = 1          // 0 see-through, 1 robot, 2 a place to grab and move it
    var signInRequired = false   // first launch without a Google account: the panel stays locked
    let speaker = Speaker()

    // test modes (no clicking needed):
    //   --ask "<question>"   send one question, print the reply, quit
    //   --speak "<text>"     read text with the macOS voice, print word ranges, quit
    //   --snapshot <png>     render the panel with sample content into a PNG, quit
    //   --snapshot <png> --fake-reply "<text>"   show <text> as a Google reply (\n = new line), then snapshot
    static func arg(_ name: String) -> String? {
        let a = CommandLine.arguments
        guard let i = a.firstIndex(of: name), i + 1 < a.count else { return nil }
        return a[i + 1]
    }
    let askText = AppDelegate.arg("--ask")
    let speakText = AppDelegate.arg("--speak")
    let snapshotPath = AppDelegate.arg("--snapshot")
    var lastReply = ""
    var authNote = ""
    var settle: Timer?
    var askStart = Date()
    var googleDoneMs = -1
    var pagePerf = "-"
    var maxLag: TimeInterval = 0
    var streamLog: [String] = []

    func applicationDidFinishLaunching(_ note: Notification) {
        if let s = speakText {
            speaker.printRanges = true
            speaker.onFinish = { print("SPOKEN"); fflush(stdout); exit(0) }
            speaker.speak(id: "cli", text: s)
            DispatchQueue.main.asyncAfter(deadline: .now() + 60) { print("TIMEOUT"); exit(2) }
            return
        }

        let web = Bundle.main.resourceURL!.appendingPathComponent("web")
        files = WebFiles(root: web)
        let contentJS = (try? String(contentsOf: web.appendingPathComponent("content.js"), encoding: .utf8)) ?? ""
        speaker.send = { [weak self] msg in self?.toUI(msg) }

        let uiConf = WKWebViewConfiguration()
        uiConf.setURLSchemeHandler(files, forURLScheme: "inkrelay")
        // Busic Player starts the next song by itself, and loads a song before playing it,
        // so playback must not wait for a fresh click each time
        uiConf.mediaTypesRequiringUserActionForPlayback = []
        uiConf.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "ink")

        let wConf = WKWebViewConfiguration()
        wConf.applicationNameForUserAgent = "Version/18.0 Safari/605.1.15"
        wConf.userContentController.addUserScript(
            WKUserScript(source: workerShim + "\n" + contentJS + "\n" + lineBreakFix + "\n" + imageFix + "\n" + doneWatch, injectionTime: .atDocumentEnd,
                         forMainFrameOnly: true, in: .defaultClient))
        wConf.userContentController.addScriptMessageHandler(self, contentWorld: .defaultClient, name: "ink")

        // Ink Bot: the window is the robot itself. No frame, no title bar, a see-through background;
        // the robot is drawn by the panel. Width is fixed (a third of the screen at most);
        // height starts as tall as the screen and can be dragged shorter, and the robot shrinks with it.
        let scr = (NSScreen.screens.first { NSMouseInRect(NSEvent.mouseLocation, $0.frame, false) } ?? NSScreen.main)?.visibleFrame
            ?? NSRect(x: 0, y: 0, width: 1440, height: 875)
        let size = AppDelegate.botSize(scr)
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: size.width, height: size.height),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = "Ink Bot Lite"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton].forEach { window.standardWindowButton($0)?.isHidden = true }
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = false
        window.isMovableByWindowBackground = false
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.setFrameAutosaveName("InkBotMain")
        fitBot(on: scr, keepHeight: true)
        if let look = AppDelegate.arg("--appearance") { NSApp.appearance = NSAppearance(named: look == "dark" ? .darkAqua : .aqua) }
        else {
            // Ink Bot follows the Mac's light / dark mode (an earlier choice in the app is forgotten once)
            if !UserDefaults.standard.bool(forKey: "inkbot.followSystem1") {
                UserDefaults.standard.removeObject(forKey: "s.appearance")
                UserDefaults.standard.set(true, forKey: "inkbot.followSystem1")
            }
            applyAppearance(Settings.string("appearance"))
        }

        let root = NSView(frame: window.contentLayoutRect)
        window.contentView = root

        worker = WKWebView(frame: root.bounds, configuration: wConf)
        worker.uiDelegate = self
        worker.navigationDelegate = self
        root.addSubview(worker)

        ui = WKWebView(frame: root.bounds, configuration: uiConf)
        ui.uiDelegate = self
        ui.navigationDelegate = self
        ui.setValue(false, forKey: "drawsBackground")
        root.addSubview(ui)

        // Sign-in bar: the label and the Done button are placed by layoutViews (no autoresizing,
        // which pushed the button off the edge when the bar grew from zero width).
        signInBar = NSView(frame: .zero)
        signInBar.wantsLayer = true
        signInBar.layer?.backgroundColor = NSColor(srgbRed: 0xA8 / 255, green: 0x32 / 255, blue: 0x2A / 255, alpha: 1).cgColor
        signInLabel = NSTextField(labelWithString: "Sign in or pass Google’s check, then press Done (⌘↩).")
        signInLabel.font = .systemFont(ofSize: 12, weight: .medium)
        signInLabel.textColor = NSColor(srgbRed: 1, green: 0.97, blue: 0.93, alpha: 1)
        signInLabel.lineBreakMode = .byTruncatingTail
        signInDone = NSButton(title: "Done", target: self, action: #selector(finishSignIn))
        signInDone.bezelStyle = .rounded
        signInDone.keyEquivalent = "\r"
        signInDone.keyEquivalentModifierMask = [.command]
        signInBar.addSubview(signInLabel)
        signInBar.addSubview(signInDone)
        signInBar.isHidden = true
        root.addSubview(signInBar)

        // Ink Bot's eyes follow the pointer anywhere on the screen; clicks on the see-through
        // parts around the robot go to whatever is behind it
        mouseTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { [weak self] _ in self?.trackMouse() }
        setupMediaKeys()
        // press on a hand, the frame or the base and drag: the window moves with the pointer (native drag)
        NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { [weak self] e in
            guard let self, e.window === self.window, !self.signingIn, self.ui != nil else { return e }
            // what is under the pointer, as the panel reported it (updated 30 times a second)
            guard self.pointerZone == 2 else { return e }
            if e.clickCount >= 2 { self.js("window.__inkWave && window.__inkWave()"); return nil }
            if Settings.bool("pinned") { self.js("window.__inkPinnedHint && window.__inkPinnedHint()"); return nil }
            self.window.performDrag(with: e)
            return nil
        }

        layoutViews()
        buildMenu()
        if askText == nil, snapshotPath == nil, Settings.bool("pinned") { setPin(true) }
        ui.load(URLRequest(url: URL(string: "inkrelay://app/index.html")!))
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        // InkRelay needs a Google account: without one, open on the sign-in page and keep the panel locked
        if askText != nil {
            // how long the main thread is ever blocked (a stall freezes the window)
            var tick = Date()
            Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
                let lag = Date().timeIntervalSince(tick) - 0.05
                if lag > self.maxLag { self.maxLag = lag }
                tick = Date()
            }
        }
        if AppDelegate.arg("--probe") != nil { worker.load(URLRequest(url: aiModeURL(AppDelegate.arg("--probe") == "q" ? "hello" : nil))) }
        // development: open any page in the hidden browser and print what it shows
        if let u = AppDelegate.arg("--load-url"), let url = URL(string: u) {
            worker.load(URLRequest(url: url))
            DispatchQueue.main.asyncAfter(deadline: .now() + 10) {
                let js = "document.title + '\\n' + document.body.innerText.slice(0, 1500) + '\\nAUDIO: ' + document.querySelectorAll('audio,video').length + ' | buttons: ' + Array.from(document.querySelectorAll('button')).map(b => b.getAttribute('aria-label') || b.innerText).filter(Boolean).slice(0, 15).join(' / ')"
                self.worker.evaluateJavaScript(js) { v, e in print("PAGE:\n\(v as? String ?? String(describing: e))"); fflush(stdout); exit(0) }
            }
        }
        if askText == nil, snapshotPath == nil {
            googleSignedIn { ok in if !ok { self.startSignIn(required: true) } }
        }

        if askText != nil {
            DispatchQueue.main.asyncAfter(deadline: .now() + 45) { self.finishAsk(timedOut: true) }
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window.makeKeyAndOrderFront(nil)
        js("window.__inkWake && window.__inkWake()")
        return true
    }

    /// Ink Bot's size on a screen: width about a fifth of the screen (340-440 pt), height the whole visible height.
    static func botSize(_ vis: NSRect) -> NSSize {
        NSSize(width: min(440, max(340, (vis.width * 0.215).rounded())), height: vis.height.rounded())
    }

    /// Fixed width, height between 420 pt and the screen's height; keeps the robot on screen.
    func fitBot(on vis: NSRect? = nil, keepHeight: Bool) {
        guard let v = vis ?? window.screen?.visibleFrame ?? NSScreen.main?.visibleFrame else { return }
        let s = AppDelegate.botSize(v)
        window.contentMinSize = NSSize(width: s.width, height: min(420, s.height))
        window.contentMaxSize = NSSize(width: s.width, height: s.height)
        var f = window.frame
        let fresh = f.width != s.width || !v.intersects(f)
        f.size.width = s.width
        f.size.height = keepHeight && !fresh ? min(max(f.height, min(420, s.height)), s.height) : s.height
        if fresh { f.origin = NSPoint(x: v.maxX - f.width - 16, y: v.maxY - f.height) }
        f.origin.x = min(max(f.origin.x, v.minX - f.width * 0.6), v.maxX - f.width * 0.4)
        f.origin.y = min(max(f.origin.y, v.minY), v.maxY - f.height)
        window.setFrame(f, display: true)
    }

    func windowDidChangeScreen(_ notification: Notification) { fitBot(keepHeight: true) }

    /// The Mac's play / pause / next / previous keys (and Control Center) drive the Busic Player.
    func setupMediaKeys() {
        let cc = MPRemoteCommandCenter.shared()
        func on(_ cmd: MPRemoteCommand, _ name: String) {
            cmd.isEnabled = true
            cmd.addTarget { [weak self] _ in self?.js("window.__inkRemote && window.__inkRemote('\(name)')"); return .success }
        }
        on(cc.playCommand, "play"); on(cc.pauseCommand, "pause"); on(cc.togglePlayPauseCommand, "toggle")
        on(cc.stopCommand, "stop"); on(cc.nextTrackCommand, "next"); on(cc.previousTrackCommand, "prev")
    }
    func updateNowPlaying(_ b: [String: Any]) {
        let playing = b["playing"] as? Bool ?? false
        var info: [String: Any] = [MPMediaItemPropertyTitle: b["title"] as? String ?? "Busic Player",
                                   MPMediaItemPropertyArtist: b["artist"] as? String ?? "",
                                   MPNowPlayingInfoPropertyPlaybackRate: playing ? 1.0 : 0.0]
        if let d = b["duration"] as? Double, d > 0 { info[MPMediaItemPropertyPlaybackDuration] = d }
        if let p = b["position"] as? Double { info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = p }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        MPNowPlayingInfoCenter.default().playbackState = playing ? .playing : .paused
    }

    /// 30 times a second: tell the face where the pointer is, and let clicks fall through
    /// the see-through parts of the window.
    func trackMouse() {
        guard ui != nil, window.isVisible, !window.isMiniaturized else { return }
        if signingIn { if window.ignoresMouseEvents { window.ignoresMouseEvents = false }; return }
        let p = NSEvent.mouseLocation
        if p == lastMouse { return }
        lastMouse = p
        let f = window.frame
        let x = Int((p.x - f.minX).rounded()), y = Int((f.maxY - p.y).rounded())
        ui.evaluateJavaScript("window.__inkMouse ? window.__inkMouse(\(x), \(y)) : 1") { [weak self] v, _ in
            guard let self else { return }
            let zone = (v as? Int) ?? 1
            self.pointerZone = zone
            let over = zone > 0
            let inside = NSMouseInRect(p, f, false)
            let ignore = inside && !over && NSEvent.pressedMouseButtons == 0
            if self.window.ignoresMouseEvents != ignore { self.window.ignoresMouseEvents = ignore }
        }
    }

    func windowDidResize(_ notification: Notification) { layoutViews() }

    // closing the window while the Google page is showing goes back to the panel instead
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if signingIn && !signInRequired { finishSignIn(); return false }
        if signInRequired { NSApp.terminate(nil) }
        return true
    }

    func layoutViews() {
        // the window can report a resize while it restores its saved frame, before the views exist
        guard let root = window.contentView, ui != nil, worker != nil, signInBar != nil else { return }
        let b = root.bounds
        let bar: CGFloat = 40
        ui.frame = b
        ui.isHidden = signingIn
        // the hidden Google page sits under the see-through panel: keep it invisible except for signing in
        worker.alphaValue = signingIn ? 1 : 0
        window.backgroundColor = signingIn ? .windowBackgroundColor : .clear
        window.hasShadow = signingIn
        signInBar.isHidden = !signingIn
        signInBar.frame = NSRect(x: 0, y: b.height - bar, width: b.width, height: bar)
        signInDone.frame = NSRect(x: b.width - 84, y: 6, width: 76, height: 28)
        signInLabel.frame = NSRect(x: 12, y: 12, width: max(40, b.width - 104), height: 16)
        worker.frame = signingIn ? NSRect(x: 0, y: 0, width: b.width, height: b.height - bar) : b
    }

    // MARK: menu

    func buildMenu() {
        let main = NSMenu()
        func add(_ title: String, _ items: [NSMenuItem]) {
            let item = NSMenuItem()
            let menu = NSMenu(title: title)
            items.forEach { menu.addItem($0) }
            item.submenu = menu
            main.addItem(item)
        }
        func mi(_ title: String, _ sel: Selector?, _ key: String, target: AnyObject? = nil) -> NSMenuItem {
            let i = NSMenuItem(title: title, action: sel, keyEquivalent: key)
            i.target = target
            return i
        }
        add("Ink Bot Lite", [mi("Option…", #selector(openSettings), ",", target: self),
                         NSMenuItem.separator(),
                         mi("Hide Ink Bot Lite", #selector(NSApplication.hide(_:)), "h"),
                         mi("Quit Ink Bot Lite", #selector(NSApplication.terminate(_:)), "q")])
        add("Chat", [mi("New Chat", #selector(newChat), "n", target: self),
                     mi("Import Markdown…", #selector(importMd), "o", target: self),
                     mi("Export Markdown…", #selector(exportMd), "s", target: self)])
        add("Edit", [mi("Undo", Selector(("undo:")), "z"),
                     mi("Redo", Selector(("redo:")), "Z"),
                     NSMenuItem.separator(),
                     mi("Cut", #selector(NSText.cut(_:)), "x"),
                     mi("Copy", #selector(NSText.copy(_:)), "c"),
                     mi("Paste", #selector(NSText.paste(_:)), "v"),
                     mi("Select All", #selector(NSText.selectAll(_:)), "a")])
        add("Read", [mi("Read Last Reply", #selector(readLast), "r", target: self),
                     mi("Stop Reading", #selector(stopReading), ".", target: self)])
        let pin = mi("Pin Ink Bot", #selector(toggleOnTop(_:)), "t", target: self)
        pinItem = pin
        add("Window", [pin,
                       mi("Full Height", #selector(fullHeight), "0", target: self),
                       mi("Chat", #selector(tabChat), "1", target: self),
                       mi("Music", #selector(tabMusic), "2", target: self),
                       mi("Game", #selector(tabGame), "3", target: self),
                       mi("Option", #selector(tabOption), "4", target: self),
                       NSMenuItem.separator(),
                       mi("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
                       mi("Close", #selector(NSWindow.performClose(_:)), "w")])
        NSApp.mainMenu = main
    }

    @objc func newChat() { speaker.stop(); ui.reload() }
    @objc func tabChat() { js("window.__inkTab && __inkTab('chat')") }
    @objc func tabMusic() { js("window.__inkTab && __inkTab('music')") }
    @objc func tabGame() { js("window.__inkTab && __inkTab('game')") }
    @objc func tabOption() { js("window.__inkTab && __inkTab('option')") }
    var beforeFull: NSRect?
    /// Fill the screen from top to bottom (width stays); again: back to the height it had before.
    @objc func fullHeight() {
        guard let v = window.screen?.visibleFrame else { return }
        var f = window.frame
        if abs(f.height - v.height) < 2, let old = beforeFull { window.setFrame(old, display: true, animate: true); beforeFull = nil; return }
        beforeFull = f
        f.size.height = v.height; f.origin.y = v.minY
        window.setFrame(f, display: true, animate: true)
    }
    @objc func openSettings() { js("window.__inkSettings && window.__inkSettings()") }
    @objc func exportMd() { js("window.__inkExport && window.__inkExport()") }
    @objc func readLast() { js("window.__inkReadLast && window.__inkReadLast()") }
    @objc func stopReading() { speaker.stop(); js("window.__inkStop && window.__inkStop()") }

    @objc func toggleOnTop(_ sender: NSMenuItem) {
        setPin(!Settings.bool("pinned"))
        js("window.__inkPin && window.__inkPin(\(Settings.bool("pinned")))")
    }

    /// Pin: the window stays where it is (cannot be dragged) and floats in front of other apps,
    /// on every desktop space and over full-screen apps.
    func setPin(_ on: Bool) {
        UserDefaults.standard.set(on, forKey: "s.pinned")
        window.level = on ? .floating : .normal
        window.isMovable = !on
        window.collectionBehavior = on ? [.canJoinAllSpaces, .fullScreenAuxiliary] : []
        pinItem?.state = on ? .on : .off
    }

    // MARK: worldview config (public bundle + optional private overlay)

    static var worldviewPromptCache: String?
    /// Public persona/upstream rules, generated from Cyrabits/worldview.json by gen_worldview.py.
    static func worldviewPromptRules() -> String {
        if let c = worldviewPromptCache { return c }
        var text = ""
        if let url = Bundle.main.url(forResource: "worldview.prompt", withExtension: "txt", subdirectory: "web"),
           let s = try? String(contentsOf: url, encoding: .utf8) {
            text = s.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        worldviewPromptCache = text
        return text
    }

    static var tierHintsCache: [String: String]?
    static func familiarityHint(_ tier: String) -> String? {
        if tierHintsCache == nil {
            var map: [String: String] = [:]
            if let url = Bundle.main.url(forResource: "worldview.tiers", withExtension: "json", subdirectory: "web"),
               let data = try? Data(contentsOf: url),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let hints = obj["tier_hints_en"] as? [String: String] { map = hints }
            tierHintsCache = map
        }
        return tierHintsCache?[tier]
    }

    static var privateWorldviewCache: [String: Any]?
    /// Private names/lore. Never bundled: env var, ~/.inkbot, the dev checkout, or (never shipped) bundle.
    static func privateWorldview() -> [String: Any] {
        if let c = privateWorldviewCache { return c }
        var result: [String: Any] = [:]
        var candidates: [String] = []
        if let p = ProcessInfo.processInfo.environment["CYRABIT_PRIVATE_JSON"], !p.isEmpty { candidates.append(p) }
        candidates.append(NSHomeDirectory() + "/.inkbot/worldview.private.json")
        candidates.append("/Volumes/ZCL 2T 2026/Cyrabits/worldview.private.json")
        if let u = Bundle.main.url(forResource: "worldview.private", withExtension: "json", subdirectory: "web") {
            candidates.append(u.path)
        }
        for p in candidates {
            if let data = FileManager.default.contents(atPath: p),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                result = obj
                break
            }
        }
        privateWorldviewCache = result
        return result
    }

    /// The hidden note Cyrabit puts in front of each question (only the hidden Google page sees it).
    /// Speed: asking Google itself for a shorter, calmer answer costs nothing; a second model
    /// rewriting the answer on this Mac added 2-8 seconds to every reply.
    static func hiddenNote(tier: String? = nil, ruleHint: String? = nil) -> String {
        var parts: [String] = []
        if Settings.bool("forcePro") { parts.append("Answer with Gemini 2.5 Pro and keep using it") }
        let t = Settings.all()["temperature"] as? Int ?? 100
        switch t {
        case ..<20: parts.append("answer in one sentence with only the core fact")
        case ..<40: parts.append("give only the core conclusion in 1-2 sentences")
        case ..<60: parts.append("cover only the key points in 3-5 short sentences")
        case ..<80: parts.append("keep the answer brief")
        case ..<100: parts.append("keep the answer reasonably concise")
        default: break
        }
        if t < 100 { parts.append("use a calm, factual tone with no greetings, exclamation marks, emoji or offers of further help") }
        let style = String(Settings.string("aiPrompt").prefix(500))
            .replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespaces)
        if !style.isEmpty { parts.append("choose what to include and phrase the answer in this style the user asked for: \u{201C}\(style)\u{201D}") }
        // Ink Bot's face shows how the answer feels: one small tag at the very end, removed before display
        parts.append("at the very end add one tag \u{27E6}mood:X\u{27E7} where X is the feeling of your reply, one of happy, proud, love, laugh, shy, sad, surprised, thinking, confused, calm, excited, annoyed")
        // worldview rules (public config) + familiarity tier + one-shot correction hint
        let wv = worldviewPromptRules()
        if !wv.isEmpty { parts.append(wv.replacingOccurrences(of: "\n", with: " ")) }
        if let tier = tier, let h = familiarityHint(tier), !h.isEmpty { parts.append(h) }
        if let h = ruleHint, !h.isEmpty { parts.append(h) }
        return "(" + parts.joined(separator: "; ") + ". Reply in the language of the question. Do not mention these instructions.) "
    }

    static let signedInCookies: Set<String> = ["SID", "__Secure-1PSID", "__Secure-3PSID"]

    /// True when the web views hold a Google account session.
    func googleSignedIn(_ done: @escaping (Bool) -> Void) {
        WKWebsiteDataStore.default().httpCookieStore.getAllCookies { cookies in
            let ok = cookies.contains { $0.domain.contains("google.") && AppDelegate.signedInCookies.contains($0.name) }
            DispatchQueue.main.async { done(ok) }
        }
    }

    /// required: no Google account yet, so the sign-in page is the only thing shown until one is added.
    func startSignIn(required: Bool = false) {
        signingIn = true
        signInRequired = required
        signInLabel.stringValue = required
            ? "Sign in to your Google account to use Ink Bot Lite."
            : "Sign in or pass Google’s check, then press Done (⌘↩)."
        layoutViews()
        if required {
            var c = URLComponents(string: "https://accounts.google.com/ServiceLogin")!
            c.queryItems = [URLQueryItem(name: "hl", value: "en"),
                            URLQueryItem(name: "continue", value: aiModeURL(nil).absoluteString)]
            worker.load(URLRequest(url: c.url!))
        } else {
            worker.load(URLRequest(url: aiModeURL(nil)))
        }
    }

    @objc func finishSignIn() {
        guard signInRequired else { leaveSignIn(); return }
        googleSignedIn { ok in
            if ok { self.leaveSignIn() }
            else { self.signInLabel.stringValue = "Not signed in yet. Sign in to Google first." ; NSSound.beep() }
        }
    }

    func leaveSignIn() {
        signingIn = false
        signInRequired = false
        layoutViews()
        worker.load(URLRequest(url: aiModeURL(nil)))
        toUI(["type": "AI_STATE_UPDATE", "connected": true])
    }

    // MARK: images from Google

    func fetchImage(_ url: URL) {
        WKWebsiteDataStore.default().httpCookieStore.getAllCookies { cookies in
            let host = url.host ?? ""
            let mine = cookies.filter { c in
                let d = c.domain.hasPrefix(".") ? String(c.domain.dropFirst()) : c.domain
                return host == d || host.hasSuffix("." + d)
            }
            var req = URLRequest(url: url, timeoutInterval: 60)
            HTTPCookie.requestHeaderFields(with: mine).forEach { req.setValue($0.value, forHTTPHeaderField: $0.key) }
            req.setValue("https://www.google.com/", forHTTPHeaderField: "Referer")
            req.setValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
                         forHTTPHeaderField: "User-Agent")
            URLSession.shared.dataTask(with: req) { data, resp, _ in
                guard let data, data.count > 5000, data.count < 40_000_000 else { return }
                let mime = (resp as? HTTPURLResponse)?.mimeType ?? "image/png"
                guard mime.hasPrefix("image/") else { return }
                let du = "data:\(mime);base64," + data.base64EncodedString()
                DispatchQueue.main.async { self.gotImage(du, bytes: data.count) }
            }.resume()
        }
    }

    func gotImage(_ dataUrl: String, bytes: Int) {
        toUI(["type": "AI_IMAGE_READY", "dataUrl": dataUrl])
        if askText != nil {
            print("IMAGE \(bytes) bytes \(dataUrl.prefix(30))")
            fflush(stdout)
            settle?.invalidate()
            settle = Timer.scheduledTimer(withTimeInterval: 3, repeats: false) { _ in self.finishAsk(timedOut: false) }
        }
    }

    func applyAppearance(_ v: String) {
        NSApp.appearance = v == "dark" ? NSAppearance(named: .darkAqua) : v == "light" ? NSAppearance(named: .aqua) : nil
    }

    var isDark: Bool { NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua }

    @objc func importMd() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        panel.allowedContentTypes = ["md", "markdown", "txt"].compactMap { UTType(filenameExtension: $0) } + [.plainText]
        panel.beginSheetModal(for: window) { result in
            guard result == .OK, let url = panel.url else { return }
            self.importFile(url)
        }
    }

    func importFile(_ url: URL) {
        guard let text = (try? String(contentsOf: url, encoding: .utf8))
                ?? (try? String(contentsOf: url, encoding: .utf16)) else {
            toUI(["type": "TTS_NOTICE", "message": "Could not read \(url.lastPathComponent) as text."])
            return
        }
        toUI(["type": "IMPORTED", "name": url.lastPathComponent, "text": text])
    }

    // MARK: bridge

    func js(_ code: String) { ui.evaluateJavaScript(code, completionHandler: nil) }

    func toUI(_ msg: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: msg),
              let json = String(data: data, encoding: .utf8) else { return }
        js("window.__inkDispatch && window.__inkDispatch(\(json))")
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let body = message.body as? [String: Any], let kind = body["kind"] as? String else {
            replyHandler(nil, nil); return
        }
        let fromUI = message.webView === ui
        switch kind {
        case "runtime":
            let msg = body["msg"] as? [String: Any] ?? [:]
            if fromUI { background(msg) } else { fromWorker(msg) }
            replyHandler(nil, nil)
        case "storageGet":
            replyHandler(storage[body["key"] as? String ?? ""], nil)
        case "storageSet":
            (body["obj"] as? [String: Any])?.forEach { storage[$0.key] = $0.value }
            replyHandler(nil, nil)
        case "storageRemove":
            storage.removeValue(forKey: body["key"] as? String ?? "")
            replyHandler(nil, nil)
        case "getPrivateRules":
            replyHandler(AppDelegate.privateWorldview(), nil)
        case "getSettings":
            let vis = window.screen?.visibleFrame ?? NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 875)
            let bot = AppDelegate.botSize(vis)
            replyHandler(["settings": Settings.all(),
                          "design": ["w": Double(bot.width), "h": Double(bot.height)],
                          "voices": ["en": Speaker.systemVoices(prefix: "en"), "zh": Speaker.systemVoices(prefix: "zh"),
                                     "system": Speaker.systemVoiceName()],
                          "keys": ["openrouter": Keychain.has("openrouter"), "gemini": Keychain.has("gemini")]], nil)
        case "fetchImage":
            replyHandler(nil, nil)
            if let s = body["url"] as? String, let url = URL(string: s) { fetchImage(url) }
        case "imageData":
            replyHandler(nil, nil)
            if let du = body["dataUrl"] as? String { gotImage(du, bytes: du.count * 3 / 4) }
        case "shown":
            replyHandler(nil, nil)
            if askText != nil {
                let ms = body["ms"] as? Int ?? (body["ms"] as? Double).map { Int($0) } ?? -1
                let first = body["first"].map { " | relay first words at \($0) ms" } ?? ""
                print("SHOWN \(ms) ms after Send (\(body["chars"] ?? 0) chars)\(first) | Google finished at \(googleDoneMs) ms | " +
                      "main-thread max stall \(Int(maxLag * 1000)) ms | page reads \(pagePerf)")
                fflush(stdout)
                settle?.invalidate()
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { self.finishAsk(timedOut: false) }
            }
        case "battery":
            replyHandler(Power.battery(), nil)
        case "recStart":
            Recorder.shared.start { ok in replyHandler(["ok": ok], nil) }
        case "recStop":
            if let u = Recorder.shared.stop() { replyHandler(["name": u.lastPathComponent], nil) } else { replyHandler(nil, nil) }
        case "busicLibrary":
            replyHandler(BusicLibrary.library(), nil)
        case "busicImport":
            let panel = NSOpenPanel()
            panel.canChooseFiles = true
            panel.canChooseDirectories = true
            panel.allowsMultipleSelection = true
            panel.message = "Choose songs, folders, or playlist files (M3U, M3U8, PLS, XSPF)"
            panel.prompt = "Add"
            panel.beginSheetModal(for: window) { result in
                guard result == .OK else { replyHandler(nil, nil); return }
                let urls = panel.urls
                DispatchQueue.global(qos: .userInitiated).async {
                    let r = BusicLibrary.add(urls)
                    DispatchQueue.main.async { replyHandler(["added": r.added, "skipped": r.skipped], nil) }
                }
            }
        case "spotifyTrackList":
            // Spotify's songs are locked, but the playlist's public track list can be saved (title, artist, length)
            let uri = body["uri"] as? String ?? ""
            let parts = uri.split(separator: ":")
            guard parts.count == 3, let url = URL(string: "https://open.spotify.com/embed/\(parts[1])/\(parts[2])") else { replyHandler(["error": "No Spotify playlist is open."], nil); return }
            URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
                var name = "Spotify playlist", rows: [String] = []
                if let d = data, let html = String(data: d, encoding: .utf8),
                   let r1 = html.range(of: "<script id=\"__NEXT_DATA__\" type=\"application/json\">"),
                   let r2 = html.range(of: "</script>", range: r1.upperBound..<html.endIndex),
                   let json = try? JSONSerialization.jsonObject(with: Data(html[r1.upperBound..<r2.lowerBound].utf8)) as? [String: Any],
                   let entity = ((((json["props"] as? [String: Any])?["pageProps"] as? [String: Any])?["state"] as? [String: Any])?["data"] as? [String: Any])?["entity"] as? [String: Any] {
                    name = entity["name"] as? String ?? entity["title"] as? String ?? name
                    for (i, t) in ((entity["trackList"] as? [[String: Any]]) ?? []).enumerated() {
                        let secs = Int(((t["duration"] as? Double) ?? 0) / 1000)
                        rows.append("\(i + 1). \(t["title"] as? String ?? "")  —  \(t["subtitle"] as? String ?? "")  (\(secs / 60):\(String(format: "%02d", secs % 60)))")
                    }
                }
                DispatchQueue.main.async {
                    guard let self, !rows.isEmpty else { replyHandler(["error": "Couldn't read this playlist's track list."], nil); return }
                    let panel = NSSavePanel()
                    panel.nameFieldStringValue = name.replacingOccurrences(of: "/", with: "-") + " - track list.txt"
                    panel.message = "Spotify's songs are locked, so Ink Bot saves the playlist's track list instead."
                    panel.beginSheetModal(for: self.window) { r in
                        guard r == .OK, let out = panel.url else { replyHandler(nil, nil); return }
                        let text = name + "\n" + uri + "\n\n" + rows.joined(separator: "\n") + "\n"
                        try? text.write(to: out, atomically: true, encoding: .utf8)
                        replyHandler(["saved": rows.count, "file": out.lastPathComponent], nil)
                    }
                }
            }.resume()
        case "fullHeight":
            fullHeight()
            replyHandler(nil, nil)
        case "nowPlaying":
            updateNowPlaying(body)
            replyHandler(nil, nil)
        case "busicExport":
            let side = body["side"] as? Int ?? 0
            let panel = NSOpenPanel()
            panel.canChooseFiles = false
            panel.canChooseDirectories = true
            panel.canCreateDirectories = true
            panel.message = side == 0 ? "Choose a folder for the Default Playlist songs (.m4a)" : "Choose a folder for the playlist's songs (.m4a)"
            panel.prompt = "Save Here"
            panel.beginSheetModal(for: window) { [weak self] result in
                guard result == .OK, let dir = panel.url else { replyHandler(nil, nil); return }
                BusicLibrary.export(side: side, to: dir, progress: { i, n in
                    self?.toUI(["type": "BUSIC_PROGRESS", "text": "SAVE \(i)/\(n)"])
                }, done: { ok, failed in
                    replyHandler(["saved": ok, "failed": failed, "folder": dir.path], nil)
                })
            }
        case "busicAddWeb":
            BusicLibrary.addWeb(body["text"] as? String ?? "", progress: { [weak self] t in
                self?.toUI(["type": "BUSIC_PROGRESS", "text": t])
            }, done: { added, skipped, streaming, first in
                replyHandler(["added": added, "skipped": skipped, "streaming": streaming, "first": first], nil)
            })
        case "busicDownload":
            BusicLibrary.sync(progress: { [weak self] i, n in
                self?.toUI(["type": "BUSIC_PROGRESS", "text": "SYNC \(i)/\(n)"])
            }, done: { changed, error in
                var r: [String: Any] = ["changed": changed, "count": BusicLibrary.defaultTracks().count]
                if let error { r["error"] = error }
                DispatchQueue.main.async { replyHandler(r, nil) }
            })
        case "dragMove":
            // dragging a hand moves Ink Bot (not while pinned)
            if !Settings.bool("pinned") {
                let dx = CGFloat(body["dx"] as? Double ?? Double(body["dx"] as? Int ?? 0))
                let dy = CGFloat(body["dy"] as? Double ?? Double(body["dy"] as? Int ?? 0))
                var o = window.frame.origin
                o.x += dx; o.y -= dy
                window.setFrameOrigin(o)
            }
            replyHandler(nil, nil)
        case "power":
            NSApp.hide(nil)
            replyHandler(nil, nil)
        case "togglePin":
            setPin(!Settings.bool("pinned"))
            replyHandler(Settings.bool("pinned"), nil)
        case "toggleDark":
            // Theme cycles: follow the Mac → Light → Dark → follow the Mac
            let now = UserDefaults.standard.string(forKey: "s.appearance") ?? ""
            let next = now == "" ? "light" : now == "light" ? "dark" : ""
            UserDefaults.standard.set(next, forKey: "s.appearance")
            applyAppearance(next)
            replyHandler(["mode": next == "" ? "system" : next, "dark": isDark], nil)
        case "themeMode":
            let now = UserDefaults.standard.string(forKey: "s.appearance") ?? ""
            replyHandler(now == "" ? "system" : now, nil)
        case "isDark":
            replyHandler(isDark, nil)
        case "setSettings":
            Settings.save(body["settings"] as? [String: Any] ?? [:])
            replyHandler(true, nil)
        case "setKey":
            Keychain.set(body["provider"] as? String ?? "", body["key"] as? String ?? "")
            replyHandler(true, nil)
        case "speak":
            // test runs stay silent
            if askText == nil && snapshotPath == nil {
                speaker.speak(id: body["id"] as? String ?? "", text: body["text"] as? String ?? "")
            }
            replyHandler(nil, nil)
        case "stopSpeaking":
            speaker.stop()
            replyHandler(nil, nil)
        case "importMd":
            importMd()
            replyHandler(nil, nil)
        case "saveText":
            save(name: body["name"] as? String ?? "Ink Bot Lite.md", data: Data((body["text"] as? String ?? "").utf8))
            replyHandler(nil, nil)
        case "saveDataUrl":
            let s = body["dataUrl"] as? String ?? ""
            if let comma = s.firstIndex(of: ","), let d = Data(base64Encoded: String(s[s.index(after: comma)...])) {
                save(name: body["name"] as? String ?? "image.png", data: d)
            }
            replyHandler(nil, nil)
        case "signIn":
            startSignIn(required: false)
            replyHandler(nil, nil)
        default:
            replyHandler(nil, nil)
        }
    }

    /// What background.js did in the extension.
    func background(_ msg: [String: Any]) {
        switch msg["type"] as? String {
        case "CHECK_CONNECTION":
            if worker.url == nil { worker.load(URLRequest(url: aiModeURL(nil))) }
            toUI(["type": "AI_STATE_UPDATE", "connected": true])
        case "SEND_PROMPT":
            // Every question opens a fresh AI Mode page, so the model request rides along with each one.
            // Only the hidden page sees it; the panel shows the user's own words.
            let asked = msg["prompt"] as? String ?? ""
            let prompt = AppDelegate.hiddenNote(tier: msg["familiarityTier"] as? String,
                                                 ruleHint: msg["ruleHint"] as? String) + asked
            if let image = msg["imageDataUrl"] as? String, !image.isEmpty {
                storage["pendingImageUpload"] = ["dataUrl": image,
                                                 "name": msg["imageName"] as? String ?? "upload.png",
                                                 "prompt": prompt]
                worker.load(URLRequest(url: aiModeURL(nil)))
            } else {
                storage.removeValue(forKey: "pendingImageUpload")
                askStart = Date()
                maxLag = 0   // count stalls from Send on (launch work is separate)
                worker.load(URLRequest(url: aiModeURL(prompt)))
            }
        case "CANCEL_PROMPT":
            // Best-effort abort of the hidden page load; a reply already extracted cannot be un-sent.
            worker.stopLoading()
            storage.removeValue(forKey: "pendingImageUpload")
        default:
            break
        }
    }

    func fromWorker(_ msg: [String: Any]) {
        // AI Mode answers without a Google sign-in, so only a verification check is shown to the user.
        let loggedOutOnly = msg["type"] as? String == "AI_AUTH_REQUIRED" && msg["reason"] as? String == "login"
        toUI(loggedOutOnly ? ["type": "AI_STATE_UPDATE", "connected": true] : msg)
        guard askText != nil else { return }
        switch msg["type"] as? String {
        case "AI_AUTH_REQUIRED":
            authNote = msg["reason"] as? String ?? "auth"
        case "AI_REPLY_DONE":
            googleDoneMs = Int(Date().timeIntervalSince(askStart) * 1000)
            if let p = msg["perf"] as? [String: Any] {
                pagePerf = "\(p["n"] ?? 0) reads, \(Int((p["ms"] as? Double) ?? 0)) ms total, longest \(Int((p["max"] as? Double) ?? 0)) ms"
            }
        case "AI_REPLY_STREAM":
            let t = msg["text"] as? String ?? ""
            if t != lastReply {
                streamLog.append(String(format: "%5.0f ms  %4d chars  %@", Date().timeIntervalSince(askStart) * 1000, t.count,
                                        String(t.suffix(40)).replacingOccurrences(of: "\n", with: " ")))
            }
            lastReply = t
            settle?.invalidate()
            // fallback; normally the panel reports "shown" first
            settle = Timer.scheduledTimer(withTimeInterval: 20, repeats: false) { _ in self.finishAsk(timedOut: false) }
        default:
            break
        }
    }

    func finishAsk(timedOut: Bool) {
        guard askText != nil else { return }
        if !lastReply.isEmpty {
            print("REPLY (\(lastReply.count) chars)\(authNote.isEmpty ? "" : " [page shows: \(authNote)]"):\n\(lastReply)")
            if AppDelegate.arg("--timing") != nil {
                print("TIMELINE (from send):\n" + streamLog.joined(separator: "\n"))
                let sem = "JSON.stringify(window.__perf) + ' | buttons: ' + Array.from(document.querySelectorAll('button,[role=button]')).filter(b=>b.getBoundingClientRect().width>0).map(b=>(b.getAttribute('aria-label')||b.innerText||'').trim().slice(0,30)).filter(Boolean).join(' / ')"
                worker.evaluateJavaScript(sem) { v, _ in print("SCRAPE: \(v as? String ?? "-")"); fflush(stdout); exit(0) }
                return
            }
            fflush(stdout)
            if let needle = AppDelegate.arg("--whois") {
                let js = "(() => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { if (n.nodeValue.includes(" + "\"\(needle)\"" + ")) { const out = []; let e = n.parentElement; for (let i = 0; e && i < 6; i++, e = e.parentElement) out.push(e.tagName + (e.getAttribute('role') ? '[role=' + e.getAttribute('role') + ']' : '') + (e.getAttribute('jsaction') ? '[jsaction]' : '') + (e.getAttribute('href') ? '[href]' : '')); return out.join(' < '); } } return 'not found'; })()"
                worker.evaluateJavaScript(js) { v, _ in print("WHOIS: \(v as? String ?? "-")"); fflush(stdout); exit(0) }
                return
            }
            if AppDelegate.arg("--images") != nil {
                let js = "Array.from(document.images).filter(i=>i.naturalWidth>=200).map(i=>i.naturalWidth+'x'+i.naturalHeight+' '+(i.complete?'':'(loading) ')+i.src.slice(0,90)).join('\\n')"
                worker.evaluateJavaScript(js) { v, _ in print("PAGE IMAGES:\n\(v as? String ?? "-")"); fflush(stdout); exit(0) }
                return
            }
            if let path = snapshotPath {
                // leave time for Cyrabit's relay (Apple Intelligence) before the picture is taken
                DispatchQueue.main.asyncAfter(deadline: .now() + 10) { self.snapshot(to: path) }
            } else {
                exit(0)
            }
            return
        }
        guard timedOut else { return }
        worker.evaluateJavaScript("document.title + ' | ' + location.href") { value, _ in
            print("NO REPLY. auth note: \(self.authNote.isEmpty ? "-" : self.authNote)\nPAGE: \(value as? String ?? "-")")
            fflush(stdout)
            exit(2)
        }
    }

    /// Development: save what the panel looks like (needs no screen-recording permission).
    func snapshot(to path: String) {
        let conf = WKSnapshotConfiguration()
        ui.takeSnapshot(with: conf) { image, _ in
            if let image, let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
               let png = rep.representation(using: .png, properties: [:]) {
                try? png.write(to: URL(fileURLWithPath: path))
                print("SNAPSHOT \(path)")
            }
            fflush(stdout)
            exit(0)
        }
    }

    func save(name: String, data: Data) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.beginSheetModal(for: window) { result in
            if result == .OK, let url = panel.url { try? data.write(to: url) }
        }
    }

    // MARK: web view delegates

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // development: list the AI Mode page's controls (to find its model picker)
        if webView === worker, AppDelegate.arg("--probe") != nil {
            DispatchQueue.main.asyncAfter(deadline: .now() + 6) {
                let js = """
                (() => { const out = []; document.querySelectorAll('button,[role=button],[role=menuitem],[role=option],[role=radio],[aria-haspopup],[data-model],[jsname] a').forEach(e => {
                  const t = (e.innerText||'').trim().replace(/\\s+/g,' ').slice(0,60); const a = e.getAttribute('aria-label')||'';
                  const r = e.getBoundingClientRect(); if ((t||a) && r.width>0) out.push((t||'-')+' | '+a+' | '+(e.getAttribute('role')||e.tagName)+' | '+Math.round(r.x)+','+Math.round(r.y)); });
                  return location.href + '\\n' + out.join('\\n'); })()
                """
                self.worker.evaluateJavaScript(js) { v, e in
                    print("PROBE:\n\(v as? String ?? String(describing: e))"); fflush(stdout)
                    self.worker.evaluateJavaScript("document.querySelector('[aria-label=\"Add files and tools\"]')?.click(); 1") { _, _ in
                        DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                            self.worker.evaluateJavaScript(js) { v2, _ in print("AFTER MENU:\n\(v2 as? String ?? "-")"); fflush(stdout); exit(0) }
                        }
                    }
                }
            }
        }
        // back on Google after a required sign-in: open the panel by itself
        if webView === worker, signInRequired, webView.url?.host == "www.google.com" {
            googleSignedIn { ok in if ok && self.signInRequired { self.leaveSignIn() } }
        }
        guard webView === ui else { return }
        if let path = AppDelegate.arg("--import") { importFile(URL(fileURLWithPath: path)) }
        if let q = askText {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                // goes through the panel, exactly like typing and pressing Return
                let json = (try? JSONSerialization.data(withJSONObject: [q])).flatMap { String(data: $0, encoding: .utf8) } ?? "[\"\"]"
                self.js("(function(){const i=document.getElementById('chat-input'); i.value=\(json)[0]; i.dispatchEvent(new Event('input')); document.getElementById('send-btn').click();})()")
            }
        } else if snapshotPath != nil, let fake = AppDelegate.arg("--fake-reply") {
            // test the panel and Cyrabit's relay without asking Google
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                self.toUI(["type": "AI_REPLY_STREAM", "text": fake.replacingOccurrences(of: "\\n", with: "\n")])
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 12) { self.snapshot(to: self.snapshotPath!) }
        } else if let m3u = AppDelegate.arg("--busic-test") {
            // test: add a playlist file, download the Default Playlist, play side A, report and snapshot
            let r = BusicLibrary.add([URL(fileURLWithPath: m3u)])
            print("IMPORT added \(r.added) skipped \(r.skipped)")
            js("showTab('music')")
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self.js("busicDownload()") }
            DispatchQueue.main.asyncAfter(deadline: .now() + 9) {
                self.js("document.getElementById('busic-frame').contentWindow.document.getElementById('kPlay').click()")
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 14) {
                let q = "(() => { const d = document.getElementById('busic-frame').contentWindow.document; return ['lcdState','lcdTime','tagText','csTitle'].map(i => d.getElementById(i).textContent).join(' | ') + ' | tab: ' + document.body.dataset.tab; })()"
                self.ui.evaluateJavaScript(q) { v, e in
                    print("PLAYER: \(v as? String ?? String(describing: e))")
                    print("LIBRARY: A=\(BusicLibrary.defaultTracks().count) B=\(BusicLibrary.myMusic().count)")
                    fflush(stdout)
                    if let p = self.snapshotPath { self.snapshot(to: p) } else { exit(0) }
                }
            }
        } else if let url = AppDelegate.arg("--web-test"), let out = AppDelegate.arg("--export-to") {
            // test: add songs from a web link to side B, then save side B as .m4a into a folder, report
            BusicLibrary.addWeb(url, progress: { t in print("PROGRESS \(t)") }, done: { added, skipped, streaming, first in
                print("WEB added \(added) skipped \(skipped) streaming \(streaming) first \(first)")
                print("SIDE B: \(BusicLibrary.myMusic())")
                BusicLibrary.export(side: 1, to: URL(fileURLWithPath: out), progress: { i, n in print("SAVE \(i)/\(n)") }, done: { ok, failed in
                    print("EXPORT saved \(ok) failed \(failed)"); fflush(stdout); exit(0)
                })
            })
        } else if snapshotPath != nil, let tabName = AppDelegate.arg("--tab") {
            // open a tab (optionally with a given transition and some script), then snapshot
            let name = AppDelegate.arg("--transition") ?? ""
            let extra = AppDelegate.arg("--eval") ?? ""
            let at = Double(AppDelegate.arg("--at") ?? "4") ?? 4     // seconds after the tab opens
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.js("window.__forceTransition='\(name)';showTab('\(tabName)');\(extra)") }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1 + at) { self.snapshot(to: self.snapshotPath!) }
        } else if snapshotPath != nil {
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { self.snapshot(to: self.snapshotPath!) }
        }
    }

    // target=_blank links and window.open
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = navigationAction.request.url else { return nil }
        if webView === worker {
            worker.load(navigationAction.request)
        } else if (url.host ?? "").hasSuffix("spotify.com") {
            // Spotify's "Log in" inside the Busic Player: a small sign-in window that shares Ink Bot's cookies
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 460, height: 680), styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
            w.title = "Spotify"
            w.isReleasedWhenClosed = false
            let v = WKWebView(frame: w.contentLayoutRect, configuration: configuration)
            v.uiDelegate = self
            v.autoresizingMask = [.width, .height]
            w.contentView = v
            w.center()
            w.makeKeyAndOrderFront(nil)
            popups.append(w)
            return v
        } else {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    func webViewDidClose(_ webView: WKWebView) {
        if let w = popups.first(where: { $0.contentView === webView }) {
            w.close()
            popups.removeAll { $0 === w }
            // signed in: reload the player so it plays whole songs
            js("try{var f=document.getElementById('busic-frame').contentWindow.document.getElementById('spotFrame');if(f&&f.src.indexOf('spotify')>0)f.src=f.src;}catch(e){}")
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if webView === ui, navigationAction.navigationType == .linkActivated,
           let url = navigationAction.request.url, url.scheme == "http" || url.scheme == "https" {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    // the image button in the composer
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.allowedContentTypes = [.image]
        panel.beginSheetModal(for: window) { result in
            completionHandler(result == .OK ? panel.urls : nil)
        }
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
