import assert from "node:assert/strict";
import test from "node:test";
import { SosRingtone } from "../src/lib/sosRingtone";

class FakeAudio {
  paused = true;
  loop = false;
  preload = "";
  volume = 0;
  currentTime = 0;
  plays = 0;
  failed = false;
  errorListener?: () => void;
  async play() {
    this.plays++;
    if (this.failed) throw new Error("Autoplay blocked");
    this.paused = false;
  }
  pause() { this.paused = true; }
  addEventListener(_type: string, listener: () => void) { this.errorListener = listener; }
  removeEventListener() { this.errorListener = undefined; }
  removeAttribute() {}
  load() {}
}

test("MP3 preview, continuous alarm, stopping, failure and cleanup", async () => {
  const audio = new FakeAudio();
  let failures = 0;
  const ring = new SosRingtone("/audio/sos-alarm-236420.mp3", () => failures++,
    () => audio as unknown as HTMLAudioElement);
  assert.equal(await ring.play(false), true);
  assert.equal(audio.loop, false);
  assert.equal(audio.paused, false);
  assert.equal(await ring.play(true), true);
  assert.equal(audio.loop, true);
  assert.equal(audio.plays, 1, "Do not restart already playing audio on polling/count changes");
  audio.currentTime = 12;
  ring.stop();
  assert.equal(audio.paused, true);
  assert.equal(audio.currentTime, 0);
  assert.equal(audio.loop, false);
  assert.equal(await ring.play(true), true);
  audio.errorListener?.();
  assert.equal(failures, 1);
  assert.equal(audio.paused, true);
  audio.failed = true;
  assert.equal(await ring.play(true), false);
  assert.equal(failures, 2);
  assert.equal(audio.loop, false);
  ring.destroy();
  assert.equal(audio.errorListener, undefined);
});
