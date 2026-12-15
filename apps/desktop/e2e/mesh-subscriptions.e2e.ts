import { expect, test } from "@playwright/test";

// Loopback RTCPeerConnections, real RTP and decoders. No speakers, files,
// external ICE servers or user input devices. Only the signal bus is local.
test("three mesh users independently start, stop and resume screen video and sound", async ({page}) => {
  await page.route("**/api/**", r => r.fulfill({ json: {items: []} }));
  await page.goto("/");
  const samples = await page.evaluate(async () => {
    const { VoiceChannelManager } = await import("/src/call/voiceChannelManager.ts");
    const audio = new AudioContext();
    const tone = () => {
      const osc = audio.createOscillator(), sink = audio.createMediaStreamDestination();
      osc.connect(sink);
      osc.start();
      return sink.stream.getAudioTracks()[0];
    };
    const timers: number[] = [];
    function picture() {
      const surface = document.createElement("canvas");
      surface.width = 224;
      surface.height = 126;
      const ctx = surface.getContext("2d")!;
      const draw = () => {
        ctx.fillStyle = "hsl(" + Math.floor(performance.now() / 4 % 360) + " 75% 60%)";
        ctx.fillRect(0,0,surface.width,surface.height);
      };
      draw();
      timers.push(window.setInterval(draw, 56));
      return surface.captureStream(16).getVideoTracks()[0];
    }
    const names = ["a","b","c"];
    const members = names.map(id => ({ sessionId:id, userId:id, membershipId:"membership-" + id }));
    const peers: Record<string,any> = {};
    const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    async function until(description: string, predicate: () => boolean | Promise<boolean>) {
      const end = performance.now() + 5000;
      while (!await predicate()) {
        if (performance.now() > end) throw new Error(description);
        await sleep(50);
      }
    }
    for (const id of names) {
      const manager = new VoiceChannelManager({}, {
        subscribe: () => () => {},
        send(event: string, msg: any) {
          queueMicrotask(() => peers[msg.target_session_id].onEvent({event,payload:{...msg,from_session_id:id}}));
          return true;
        }
      });
      manager.localStream = new MediaStream([tone()]);
      manager.snapshot = { ...manager.getSnapshot(), state:"active", selfSessionId:id, channelId:"test", participants:members };
      manager.membership = { self:members.find(p => p.sessionId === id), channelId:"test" };
      peers[id] = manager;
    }
    function publish(id: string) {
      const sender = peers[id];
      sender.share.video = picture();
      sender.share.audio = tone();
      for (const track of [sender.share.video,sender.share.audio]) {
        sender.localStream.addTrack(track);
        sender.mediaAddTrack(track);
      }
      sender.update({ screenSharing:true });
      sender.broadcastState();
    }
    const receiver = (viewer: string, owner: string, kind: string): RTCRtpReceiver | undefined => {
      const who = peers[viewer];
      const track = kind === "voice" || kind === "sound"
        ? who.getRemoteAudioTracks(owner)[kind === "voice" ? "voice" : "screen"]
        : who.getRemoteVideoStream(owner,kind)?.getVideoTracks()[0];
      if (!track) return;
      return who.peers.get(owner).pc.getReceivers().find((r:RTCRtpReceiver) => r.track === track);
    };
    async function sample(r?: RTCRtpReceiver) {
      const report = r && await r.getStats();
      const entry = report && Array.from(report.values()).find((s:any) => s.type === "inbound-rtp");
      return { bytes:entry?.bytesReceived || 0, frames:entry?.framesDecoded || 0 };
    }
    const ready = async (viewer: string, owner: string) =>
      (await sample(receiver(viewer,owner,"screen"))).frames > 1 && (await sample(receiver(viewer,owner,"sound"))).bytes > 0;
    try {
      await audio.resume();
      await peers.b.dialPeer(members[0]);
      await peers.c.dialPeer(members[0]);
      await peers.c.dialPeer(members[1]);
      await until("three voice connections", () => names.every(id => peers[id].peers.size === 2 &&
        [...peers[id].peers.values()].every((p:any) => p.pc.connectionState === "connected" && !p.wantsScreen)));
      peers.a.cameraTrack = picture();
      peers.a.localStream.addTrack(peers.a.cameraTrack);
      peers.a.mediaAddTrack(peers.a.cameraTrack);
      publish("a");
      publish("b");
      publish("c");
      await until("screen notices and camera", async () =>
        peers.c.snapshot.participants.filter((p:any) => p.screenSharing && p.watchingScreen === false).length === 2 &&
        (await sample(receiver("c","a","camera"))).frames > 1);
      const screenSenders = (viewer:string) => ["a","b"].filter(owner =>
        peers[owner].peers.get(viewer).pc.getSenders().some((s:RTCRtpSender) => s.track === peers[owner].screenTrack)).length;
      const counts = [screenSenders("c")];
      peers.a.setScreenSubscription("c",true);
      peers.c.setScreenSubscription("a",true);
      await until("two-way screens with sound", async () => await ready("a","c") && await ready("c","a"));
      counts.push(screenSenders("c"));
      peers.c.setAllScreenSubscriptions(true);
      await until("simultaneous second screen", () => ready("c","b"));
      counts.push(screenSenders("c"));
      const previous = receiver("c","a","screen"), sound = receiver("c","a","sound");
      peers.c.setScreenSubscription("a",false);
      await until("drop outgoing screen and retain separate share", () => screenSenders("c") === 1 &&
        peers.a.peers.get("c").pc.signalingState === "stable" && !receiver("c","a","sound"));
      counts.push(screenSenders("c"));
      const read = async () => Promise.all([
        sample(previous), sample(sound), sample(receiver("c","a","voice")), sample(receiver("c","a","camera")),
        sample(receiver("c","b","screen")), sample(receiver("a","c","screen")),
      ]);
      await sleep(250);
      const before = await read();
      await sleep(500);
      const after = await read();
      const resumeStart = performance.now();
      peers.c.setScreenSubscription("a",true);
      await until("screen resumed", () => ready("c","a"));
      const resume = Math.round(performance.now()-resumeStart);
      peers.c.setAllScreenSubscriptions(false);
      await until("no screens to viewer", () => screenSenders("c") === 0);
      counts.push(screenSenders("c"));
      return {counts,before,after,resume};
    } finally {
      timers.forEach(id => clearInterval(id));
      names.forEach(id => {
        peers[id].closeTransport();
        peers[id].localStream.getTracks().forEach((t:MediaStreamTrack) => t.stop());
      });
      await audio.close();
    }
  });
  expect(samples.counts).toEqual([0,1,2,1,0]);
  for (const i of [0,1]) {
    expect(samples.after[i].bytes).toBeLessThanOrEqual(samples.before[i].bytes);
    expect(samples.after[i].frames).toBeLessThanOrEqual(samples.before[i].frames);
  }
  for (const i of [2,3,4,5]) expect(samples.after[i].bytes).toBeGreaterThan(samples.before[i].bytes);
  for (const i of [3,4,5]) expect(samples.after[i].frames).toBeGreaterThan(samples.before[i].frames);
  await test.info().attach("mesh-rtp", {body:JSON.stringify(samples),contentType:"application/json"});
});
