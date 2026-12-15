import { afterEach, expect, it, vi } from "vitest";
import { SfuSession } from "./sfuSession";
import type { ScreenSelection } from "./screenSubscriptions";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function fixture() {
  vi.useFakeTimers();
  const sockets: Socket[] = [];
  class Socket {
    static OPEN = 1;
    readyState = 1;
    onopen?: () => void;
    onclose?: () => void;
    onmessage?: (ev: { data:string }) => void;
    sent: {event:string, payload:unknown}[] = [];
    constructor(readonly url:string) {
      sockets.push(this);
      queueMicrotask(() => this.onopen?.());
    }
    send(data:string) { this.sent.push(JSON.parse(data)); }
    close() { this.readyState = 3; this.onclose?.(); }
  }
  class Peer {
    connectionState = "connected";
    signalingState = "stable";
    localDescription = { type:"offer", sdp:"test" };
    async createOffer() { return this.localDescription; }
    async setLocalDescription() {}
    close() { this.connectionState = "closed"; }
  }
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("RTCPeerConnection", Peer);
  const refreshIceServers = vi.fn(async ():Promise<RTCIceServer[]> => []);
  const getTicket = vi.fn(async () => "fixture");
  const selection: ScreenSelection = {all:false,sessionIds:[]};
  const session = new SfuSession({
    wsUrl:"ws://127.0.0.1/sfu/ws", serverUrl:"", getAccessToken:() => null,
    getTicket, channelId:"room", iceServers:[], getScreenSelection:()=>selection,
    refreshIceServers, onRemoteChange:vi.fn(),
  });
  const start = async () => {
    const joining = session.start({getTracks:()=>[]} as unknown as MediaStream);
    await vi.advanceTimersByTimeAsync(150);
    await joining;
  };
  return { session, start, sockets, refreshIceServers, getTicket, selection };
}

it("joins in manual mode, sends complete selections once and restores them on a new socket", async () => {
  const {session, start, sockets, selection, refreshIceServers} = fixture();
  await start();
  try {
    const first = sockets[0];
    expect(new URL(first.url).searchParams.get("screens")).toBe("manual");
    expect(first.sent[0]).toEqual({event:"sub.screens",payload:{all:false,sessionIds:[]}});
    selection.sessionIds = ["publisher"];
    session.syncScreenSelection();
    session.syncScreenSelection();
    expect(first.sent.filter(msg=>msg.event === "sub.screens")).toHaveLength(2);
    const ack = {data:JSON.stringify({event:"sub.screens.applied",payload:selection})};
    first.onmessage!(ack);
    expect(session.screenSelectionApplied).toBe(true);
    first.close();
    expect(session.screenSelectionApplied).toBe(false);
    await vi.advanceTimersByTimeAsync(700);
    expect(refreshIceServers).toHaveBeenCalledTimes(1);
    expect(sockets[1].sent[0]).toEqual({event:"sub.screens",payload:selection});
    expect(sockets[1].url).not.toContain("publisher");
    first.onmessage!(ack);
    expect(session.screenSelectionApplied).toBe(false);
    sockets[1].onmessage!(ack);
    expect(session.screenSelectionApplied).toBe(true);
  } finally { session.stop(); }
});

it("leaving while refreshing TURN configuration cannot issue a late ticket or resurrect a connection", async () => {
  const {session,start,sockets,refreshIceServers,getTicket} = fixture();
  await start();
  let resolve!: (value:RTCIceServer[])=>void;
  refreshIceServers.mockReturnValue(new Promise(res => {resolve=res;}));
  sockets[0].close();
  await vi.advanceTimersByTimeAsync(600);
  expect(refreshIceServers).toHaveBeenCalledTimes(1);
  session.stop();
  resolve([]);
  await vi.advanceTimersByTimeAsync(35000);
  expect(getTicket).toHaveBeenCalledTimes(1);
  expect(sockets).toHaveLength(1);
  expect(session.getPeerConnections()).toEqual({pub:null,sub:null});
});
