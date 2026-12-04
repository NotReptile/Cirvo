import { expect, test } from "@playwright/test";

test("the stream context menu changes and resets only this listener's screen volume", async ({page}) => {
  await page.route("**/api/**", r => r.fulfill({ json:{items:[], actions:[]} }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(3);
    const s = qa.state();
    s.selectedChannelId = "qa-voice";
    s.voiceSnapshot = {state:"active",channelId:"qa-voice",selfSessionId:"qa-me-device",cameraOn:false,muted:false,
      participants:[{userId:"qa-me",sessionId:"qa-me-device",username:"qa_me"},
        {userId:"qa-user-0",sessionId:"peer-0",username:"qa_user_0", screenSharing:true}]};
    qa.replaceVoiceManager({getSnapshot:() => s.voiceSnapshot,isActive:() => true,
      getLocalStream:() => null, getRemoteStream:() => null,getLocalVideoStream:() => null,getRemoteVideoStream:() => null,
      getRemoteAudioTracks:() => ({voice:null,screen:null})});
    qa.render();
  });
  const member = page.locator('[data-voice-tile="peer-0"]');
  const share = page.locator('[data-voice-stream="peer-0"]');
  await member.click({button:"right"});
  const slider = (kind:string) => page.locator(`[data-member-volume="${kind}"]`);
  const setVolume = async (kind:string, value:string) => {
    await slider(kind).evaluate((element, next) => {
      (element as HTMLInputElement).value = next;
      element.dispatchEvent(new Event("input", {bubbles:true}));
    }, value);
  };
  await setVolume("voice","61");
  await page.keyboard.press("Escape");
  await share.click({button:"right"});
  await expect(slider("voice")).toHaveCount(0);
  await setVolume("screen","38");
  await page.keyboard.press("Escape");
  await share.click({button:"right"});
  await expect(slider("screen")).toHaveValue("38");
  await page.locator('[data-member-action="reset-volume"]').click();
  await page.keyboard.press("Escape");
  await member.click({button:"right"});
  await expect(slider("voice")).toHaveValue("61");
  await expect(slider("screen")).toHaveValue("100");
});
