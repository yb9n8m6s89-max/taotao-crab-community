'use strict';
// Independent, side-effect-free policy for "voice hands a plan to Claude".
// It never changes the user's global setting; it only decides the mode of this
// one execution and whether a mouse confirmation is mandatory.
const ORDER=Object.freeze({plan:0,default:1,acceptEdits:2,dontAsk:3,auto:4,bypassPermissions:5});
const DESTINATIONS=new Set(['new-window','current-window','existing-session']);
const VOICE_MODES=new Set(['acceptEdits','follow-global']);
const MESSAGES=Object.freeze({
  VOICE_EXECUTION_POLICY:'权限设置无法识别，已取消这次语音执行',
  VOICE_DESTINATION_UNAVAILABLE:'这个对话已经不可用，请重新选择',
  VOICE_DESTINATION_BUSY:'这个对话正在执行任务，请等它结束后再交给它'
});
const fail=code=>({ok:false,code,message:MESSAGES[code]});
const known=value=>typeof value==='string'&&Object.hasOwn(ORDER,value);
// 14.2：已有对话的权限里需要鼠标确认的只有比「自动编辑」更放得开的两档：
// auto 和 bypassPermissions。依据是官方权限文档（https://code.claude.com/docs/
// en/permissions，2026-10 查证）描述的实际行为：
// - auto：Claude 直接执行、不做常规的逐条询问，由单独的分类器在后台把关；
//   语音口头「确定」不能代替这条防线，必须鼠标确认。
// - bypassPermissions：跳过权限提示与安全检查直接执行，必须鼠标确认（8.7）。
// - dontAsk：不会自动放行原本需要提示的新操作（这类调用会被直接拒绝），
//   已有的允许规则和预批准工具继续生效——它没有新增「不问就做」的口子，
//   本次不把它当作自动放宽，因此不需要鼠标确认。
// 以上是查证当日官方文档的语义；若日后文档变化，按 fail closed 处理（宁可多确认）。
const MOUSE_CONFIRM=mode=>mode==='auto'||mode==='bypassPermissions';

function resolveVoicePermission({globalMode='default',voiceMode='acceptEdits',destination='new-window',existing=null,ownerMode}={}){
  if(!known(globalMode)||!VOICE_MODES.has(voiceMode)||!DESTINATIONS.has(destination))return fail('VOICE_EXECUTION_POLICY');
  if(destination==='existing-session'){
    if(!existing||typeof existing!=='object'||typeof existing.sessionId!=='string'||!existing.sessionId)return fail('VOICE_DESTINATION_UNAVAILABLE');
    if(existing.busy===true)return fail('VOICE_DESTINATION_BUSY');
    // A running conversation keeps whatever mode it was started with. The CLI
    // does not document a per-message way to tighten it, so auto and
    // bypassPermissions (14.2) must be acknowledged with a real click instead
    // of a spoken 确定.
    const mode=known(existing.permissionMode)?existing.permissionMode:globalMode;
    // A force-asked phone owner must not reach a wider conversation through the
    // existing-session path either: looser than the owner floor is refused.
    if(known(ownerMode)&&ORDER[mode]>ORDER[ownerMode])return fail('VOICE_EXECUTION_POLICY');
    return {ok:true,mode,source:'existing',riskConfirm:MOUSE_CONFIRM(mode)};
  }
  // 8.7: a fresh desktop voice task runs exactly acceptEdits; only an explicit
  // "follow global settings" choice may inherit the global mode, and even then
  // auto and bypassPermissions (14.2) still require a real mouse confirmation.
  if(voiceMode==='follow-global')return {ok:true,mode:globalMode,source:'global',riskConfirm:MOUSE_CONFIRM(globalMode)};
  // The owner floor applies to phone owners only (main passes it just for
  // them): force-ask kept default/plan is never upgraded to acceptEdits.
  // Desktop global default/plan/bypass never tighten or loosen the exact
  // acceptEdits voice default.
  if(known(ownerMode)&&ORDER[ownerMode]<ORDER.acceptEdits)return {ok:true,mode:ownerMode,source:'owner',riskConfirm:false};
  return {ok:true,mode:'acceptEdits',source:'voice',riskConfirm:false};
}
function requiresMouseRiskConfirmation(policy){return !!policy&&policy.ok===true&&policy.riskConfirm===true;}
module.exports={resolveVoicePermission,requiresMouseRiskConfirmation,ORDER};
