import { describe, expect, it } from "vitest";
import { ScreenSubscriptions } from "./screenSubscriptions";
import type { VoiceParticipant } from "./voiceChannelManager";

function peer(id: string, sharing = true, membership = id): VoiceParticipant {
  return { sessionId: id, membershipId: membership, userId: id, username: id, joinedAt: "", screenSharing: sharing };
}

describe("watching screens", () => {
  it("uses explicit selection by default, excludes self, and leaves later shares unselected", () => {
    const choices = new ScreenSubscriptions(false);
    const initial = choices.reconcile([], [peer("me"), peer("a"), peer("camera", false)], "me");
    expect(initial.map(p => p.watchingScreen)).toEqual([undefined, false, undefined]);
    expect(choices.selection(initial)).toEqual({all:false, sessionIds:[]});
    choices.set("a",true);
    const another = choices.reconcile(initial, [...initial, peer("b")], "me");
    expect(choices.selection(another)).toEqual({all:false, sessionIds:["a"]});
    const replacement = choices.reconcile(another, [{...peer("a"), screenVideoTrackId:"next"}], "me");
    expect(replacement[0].watchingScreen).toBe(true);
    const newMembership = choices.reconcile(replacement, [peer("a",true,"new")], "me");
    expect(newMembership[0].watchingScreen).toBe(false);
  });

  it("drops the exception after a real stop or exit and supports the all and audio buttons", () => {
    const choices = new ScreenSubscriptions(true);
    const selected = choices.reconcile([], [peer("a"),peer("b")], "me");
    expect(choices.selection(selected)).toEqual({all:true, sessionIds:[]});
    choices.set("b",false);
    const one = choices.reconcile(selected, selected, "me");
    expect(choices.selection(one)).toEqual({all:false, sessionIds:["a"]});
    const afterExit = choices.reconcile(one, [peer("a")], "me");
    expect(choices.selection(afterExit)).toEqual({all:true, sessionIds:[]});
    choices.setAll(false);
    choices.set("a",true);
    const stopped = choices.reconcile(afterExit, [peer("a", false)], "me");
    expect(choices.reconcile(stopped,[peer("a")],"me")[0].watchingScreen).toBe(false);
    choices.setAll(true);
    expect(choices.watches("new")).toBe(true);
  });
});
