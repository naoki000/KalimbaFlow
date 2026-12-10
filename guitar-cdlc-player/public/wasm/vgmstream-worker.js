/* Classic worker: decodes a Rocksmith WEM (Wwise Vorbis) to 16-bit WAV with the official
 * vgmstream WebAssembly build (ISC license). One worker instance per decode keeps memory
 * bounded: terminating the worker frees the whole wasm heap. */
/* eslint-disable no-undef */
self.onmessage = function (ev) {
  var wem = new Uint8Array(ev.data.wem);
  var log = [];
  self.Module = {
    noInitialRun: true,
    locateFile: function (p) {
      return new URL(p, self.location.href).href;
    },
    print: function (s) {
      log.push(String(s));
    },
    printErr: function (s) {
      log.push(String(s));
    },
    onRuntimeInitialized: function () {
      try {
        FS.writeFile('/in.wem', wem);
        wem = null;
        try {
          callMain(['-o', '/out.wav', '/in.wem']);
        } catch (e) {
          /* emscripten throws ExitStatus on exit(); output file tells success */
        }
        var out = FS.readFile('/out.wav');
        var copy = out.byteOffset === 0 && out.byteLength === out.buffer.byteLength ? out : out.slice();
        self.postMessage({ wav: copy.buffer, log: log.join('\n') }, [copy.buffer]);
      } catch (e) {
        self.postMessage({ error: 'vgmstream could not decode this audio: ' + (e && e.message ? e.message : e), log: log.join('\n') });
      }
    },
  };
  try {
    importScripts('vgmstream-cli.js');
  } catch (e) {
    self.postMessage({ error: 'Failed to load the audio decoder (offline cache missing?): ' + e });
  }
};
