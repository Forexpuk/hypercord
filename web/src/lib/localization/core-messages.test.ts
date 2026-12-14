import fs from "node:fs";
import path from "node:path";
import { SLASH_COMMANDS } from "../app-types";
import { describe, expect, it } from "vitest";
import { CORE_ENGLISH, LEGACY_RUSSIAN, createCoreMessageLookup, corePlaceholderNames, matchingCorePlaceholders, formatCoreDateTime, formatCoreBytes, describeCoreSlashCommand, formatCoreMessage, formatNumberedDeviceLabel, type CoreMessageKey } from "./core-messages";

describe("Embedded Core settings catalog", () => {
  it("defines non-empty matching English and transitional Russian coverage", () => {
    expect(Object.keys(CORE_ENGLISH)).toHaveLength(1254);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("registry.")).sort()).toEqual([
      "registry.alreadyInstalled",
      "registry.cannotDeleteBuiltin",
      "registry.loadError",
      "registry.localChanged",
      "registry.localIssueBanner",
      "registry.localLimitReached",
      "registry.localUnavailable",
      "registry.manifest.actionsMustBeArray",
      "registry.manifest.clientKindOnly",
      "registry.manifest.declarativeViewOnly",
      "registry.manifest.descriptionTooLong",
      "registry.manifest.exceedsMaxBytes",
      "registry.manifest.incompatibleApiVersion",
      "registry.manifest.invalidActionEventTopic",
      "registry.manifest.invalidActionLabel",
      "registry.manifest.invalidClientAction",
      "registry.manifest.invalidId",
      "registry.manifest.invalidNameLength",
      "registry.manifest.invalidOrDuplicateActionId",
      "registry.manifest.invalidOrDuplicateSettingKey",
      "registry.manifest.invalidSemver",
      "registry.manifest.invalidSettingField",
      "registry.manifest.markdownTooLong",
      "registry.manifest.missingClientEntrypoint",
      "registry.manifest.mustBeObject",
      "registry.manifest.normalizedExceedsMaxBytes",
      "registry.manifest.permissionForbidden",
      "registry.manifest.permissionsMustBeArray",
      "registry.manifest.reservedBuiltinPrefix",
      "registry.manifest.secretSettingForbidden",
      "registry.manifest.selectSettingOptionsRequired",
      "registry.manifest.serverActionForbidden",
      "registry.manifest.serverEntrypointForbidden",
      "registry.manifest.settingsSchemaMustBeArray",
      "registry.manifest.tooManySettingsFields",
      "registry.manifest.unsupportedSettingType",
      "registry.manifest.unsupportedSlot",
      "registry.manifestIdMismatch",
      "registry.moduleKindFallback",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("monitor.button.") || key.startsWith("workspace.signedWidget.")).sort()).toEqual([
      "monitor.button.connectedTitle",
      "monitor.button.disconnectedTitle",
      "monitor.button.label",
      "monitor.button.mobileLabel",
      "monitor.button.updateAvailable",
      "workspace.signedWidget.activationUnavailable",
      "workspace.signedWidget.closeDetails",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("p2p.")).sort()).toEqual([
      "p2p.cancelled",
      "p2p.cancelledNoData",
      "p2p.cancelledRoomKeyChanged",
      "p2p.deliveredSummary",
      "p2p.error.ackTimeout",
      "p2p.error.busy",
      "p2p.error.channelNotOpen",
      "p2p.error.noRoomKey",
      "p2p.error.tooLarge",
      "p2p.notConfirmed",
      "p2p.receiveStartError",
      "p2p.receivedAckFailed",
      "p2p.receivedSummary",
      "p2p.receivingProgress",
      "p2p.receivingStart",
      "p2p.rejectedIntegrity",
      "p2p.rejectedMalformed",
      "p2p.rejectedSizeMismatch",
      "p2p.replayLimitBlocked",
      "p2p.sendingProgress",
      "p2p.sendingStart",
      "p2p.speedPerSec",
      "p2p.transferError",
      "p2p.waitingConfirmation",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("chat.") || key.startsWith("ws.")).sort()).toEqual([
      "chat.decryptError",
      "chat.encryptedEpoch",
      "chat.fileDisconnected",
      "chat.fileDownloadError",
      "chat.fileLargeDownloadHint",
      "chat.fileNoRoomKey",
      "chat.fileSendError",
      "chat.fingerprintNoRoomKey",
      "chat.noRoomKeyAdminHint",
      "chat.pollFormatHint",
      "chat.todoDefaultTitle",
      "ws.notify.mention",
      "ws.notify.newMessage",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("app.") || key === "widget.requiresAttention").sort()).toEqual([
      "app.e2eeFingerprint.close",
      "app.e2eeFingerprint.description",
      "app.e2eeFingerprint.title",
      "app.edit.disconnected",
      "app.edit.missingEpochKey",
      "app.fullscreen.label",
      "app.fullscreen.minimize",
      "app.fullscreen.resetZoom",
      "app.fullscreen.zoomIn",
      "app.fullscreen.zoomOut",
      "app.keys.botOwnerNotFound",
      "app.keys.botSignatureRefreshFailed",
      "app.keys.botVerifyFailed",
      "app.keys.currentEpochNotFound",
      "app.keys.emptyRecipients",
      "app.keys.invalidBotPubkey",
      "app.keys.invalidMcpPubkey",
      "app.keys.invalidMcpRecipient",
      "app.keys.invalidMcpRecipientPubkey",
      "app.keys.memberInvalidIdentityKey",
      "app.keys.memberInvalidMlkemKey",
      "app.keys.memberMissingIdentityKey",
      "app.keys.missingAdminMlkemSeed",
      "app.keys.missingLocalRoomKeys",
      "app.keys.noAdminSession",
      "app.keys.reissueSelfRecoveryFailed",
      "app.keys.sessionChangedDuringSync",
      "widget.requiresAttention",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("settings.admin.")).sort()).toEqual([
      "settings.admin.description",
      "settings.admin.files.delete",
      "settings.admin.files.empty",
      "settings.admin.files.heading",
      "settings.admin.files.refresh",
      "settings.admin.perm.createChannels",
      "settings.admin.perm.createChannels.desc",
      "settings.admin.perm.deleteAnyMessages",
      "settings.admin.perm.deleteAnyMessages.desc",
      "settings.admin.perm.deleteOwnMessages",
      "settings.admin.perm.deleteOwnMessages.desc",
      "settings.admin.perm.editOwnMessages",
      "settings.admin.perm.editOwnMessages.desc",
      "settings.admin.perm.installClientPlugins",
      "settings.admin.perm.installClientPlugins.desc",
      "settings.admin.perm.manageKanban",
      "settings.admin.perm.manageKanban.desc",
      "settings.admin.perm.pinMessages",
      "settings.admin.perm.pinMessages.desc",
      "settings.admin.perm.triggerFx",
      "settings.admin.perm.triggerFx.desc",
      "settings.admin.perm.uploadFiles",
      "settings.admin.perm.uploadFiles.desc",
      "settings.admin.perm.useP2pCalls",
      "settings.admin.perm.useP2pCalls.desc",
      "settings.admin.perm.useSharedMedia",
      "settings.admin.perm.useSharedMedia.desc",
      "settings.admin.perm.useVoice",
      "settings.admin.perm.useVoice.desc",
      "settings.admin.perm.useWhiteboard",
      "settings.admin.perm.useWhiteboard.desc",
      "settings.admin.tab.bots",
      "settings.admin.tab.files",
      "settings.admin.tab.keys",
      "settings.admin.tab.users",
      "settings.admin.title",
      "settings.admin.users.adminNote",
      "settings.admin.users.empty",
      "settings.admin.users.httpError",
      "settings.admin.users.networkError",
      "settings.admin.users.roleAdmin",
      "settings.admin.users.roleAria",
      "settings.admin.users.roleMember",
      "settings.admin.users.roleShortAdmin",
      "settings.admin.users.saved",
      "settings.admin.users.selectAria",
      "settings.admin.users.title",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("dialogs.signedWidget.")).sort()).toEqual([
      "dialogs.signedWidget.activation.allowDisplay",
      "dialogs.signedWidget.activation.allowOpen",
      "dialogs.signedWidget.activation.ariaLabel",
      "dialogs.signedWidget.activation.factsLabel",
      "dialogs.signedWidget.activation.installChanged",
      "dialogs.signedWidget.activation.keyLabel",
      "dialogs.signedWidget.activation.launchButton",
      "dialogs.signedWidget.activation.launchError",
      "dialogs.signedWidget.activation.verifyButton",
      "dialogs.signedWidget.activation.warning",
      "dialogs.signedWidget.ariaLabel",
      "dialogs.signedWidget.cancel",
      "dialogs.signedWidget.confirmCheckbox",
      "dialogs.signedWidget.fileLabel",
      "dialogs.signedWidget.fileTooLarge",
      "dialogs.signedWidget.heading",
      "dialogs.signedWidget.installChanged",
      "dialogs.signedWidget.installDisabled",
      "dialogs.signedWidget.installError",
      "dialogs.signedWidget.keyLabel",
      "dialogs.signedWidget.keySha256",
      "dialogs.signedWidget.keyWarning",
      "dialogs.signedWidget.mismatchError",
      "dialogs.signedWidget.newInstall",
      "dialogs.signedWidget.none",
      "dialogs.signedWidget.packageSha256",
      "dialogs.signedWidget.requestedPermissions",
      "dialogs.signedWidget.savedDisabledNote",
      "dialogs.signedWidget.updateDisabled",
      "dialogs.signedWidget.updateFrom",
      "dialogs.signedWidget.verifyButton",
      "dialogs.signedWidget.verifyError",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("dialogs.plugins.")).sort()).toEqual([
      "dialogs.plugins.activeCount",
      "dialogs.plugins.addPlugin",
      "dialogs.plugins.card.deleteAria",
      "dialogs.plugins.card.deleteError",
      "dialogs.plugins.card.deleteTitle",
      "dialogs.plugins.card.deletedFeedback",
      "dialogs.plugins.card.disabledAdmin",
      "dialogs.plugins.card.disabledLocal",
      "dialogs.plugins.card.disabledShort",
      "dialogs.plugins.card.error",
      "dialogs.plugins.card.grantTitle",
      "dialogs.plugins.card.hiddenDevice",
      "dialogs.plugins.card.hiddenFeedback",
      "dialogs.plugins.card.hiddenTitle",
      "dialogs.plugins.card.hideOnDeviceAria",
      "dialogs.plugins.card.launchAria",
      "dialogs.plugins.card.me",
      "dialogs.plugins.card.moduleDisabled",
      "dialogs.plugins.card.moduleHidden",
      "dialogs.plugins.card.openModule",
      "dialogs.plugins.card.personalBadge",
      "dialogs.plugins.card.pinAria",
      "dialogs.plugins.card.pinTitle",
      "dialogs.plugins.card.pinnedFeedback",
      "dialogs.plugins.card.revokeAria",
      "dialogs.plugins.card.revokeTitle",
      "dialogs.plugins.card.server",
      "dialogs.plugins.card.serverDisableAria",
      "dialogs.plugins.card.serverDisabledFeedback",
      "dialogs.plugins.card.serverDisabledTitle",
      "dialogs.plugins.card.serverEnableAria",
      "dialogs.plugins.card.serverEnabledFeedback",
      "dialogs.plugins.card.serverEnabledTitle",
      "dialogs.plugins.card.settingsAria",
      "dialogs.plugins.card.settingsTitle",
      "dialogs.plugins.card.showOnDeviceAria",
      "dialogs.plugins.card.shownFeedback",
      "dialogs.plugins.card.shownTitle",
      "dialogs.plugins.card.signedActivationUnavailable",
      "dialogs.plugins.card.signedActive",
      "dialogs.plugins.card.signedInactive",
      "dialogs.plugins.card.unpinAria",
      "dialogs.plugins.card.unpinTitle",
      "dialogs.plugins.card.unpinnedFeedback",
      "dialogs.plugins.card.updateAria",
      "dialogs.plugins.card.updateTitle",
      "dialogs.plugins.catalogSettings",
      "dialogs.plugins.close",
      "dialogs.plugins.description",
      "dialogs.plugins.dismiss",
      "dialogs.plugins.empty",
      "dialogs.plugins.filter",
      "dialogs.plugins.group.installed",
      "dialogs.plugins.group.new",
      "dialogs.plugins.group.pinned",
      "dialogs.plugins.group.popular",
      "dialogs.plugins.hideForm",
      "dialogs.plugins.hideFormAria",
      "dialogs.plugins.install.cancel",
      "dialogs.plugins.install.defaultDescription",
      "dialogs.plugins.install.defaultMarkdown",
      "dialogs.plugins.install.defaultPingAction",
      "dialogs.plugins.install.descriptionLabel",
      "dialogs.plugins.install.descriptionPlaceholder",
      "dialogs.plugins.install.error",
      "dialogs.plugins.install.idLabel",
      "dialogs.plugins.install.kindClient",
      "dialogs.plugins.install.kindHybrid",
      "dialogs.plugins.install.kindLabel",
      "dialogs.plugins.install.kindServer",
      "dialogs.plugins.install.localInstalledFeedback",
      "dialogs.plugins.install.localUnavailable",
      "dialogs.plugins.install.nameLabel",
      "dialogs.plugins.install.namePlaceholder",
      "dialogs.plugins.install.personalClientNotePrefix",
      "dialogs.plugins.install.personalClientNoteSuffix",
      "dialogs.plugins.install.rawJsonLabel",
      "dialogs.plugins.install.rawJsonSampleName",
      "dialogs.plugins.install.rawJsonToggle",
      "dialogs.plugins.install.scopeAria",
      "dialogs.plugins.install.scopeLocal",
      "dialogs.plugins.install.scopeServer",
      "dialogs.plugins.install.serverInstalledFeedback",
      "dialogs.plugins.install.soundpadButton",
      "dialogs.plugins.install.soundpadError",
      "dialogs.plugins.install.soundpadInstalledFeedback",
      "dialogs.plugins.install.submitLocal",
      "dialogs.plugins.install.submitServer",
      "dialogs.plugins.install.submitting",
      "dialogs.plugins.install.versionLabel",
      "dialogs.plugins.installClientPlugin",
      "dialogs.plugins.installSigned",
      "dialogs.plugins.loading",
      "dialogs.plugins.localRegistryError",
      "dialogs.plugins.localRegistryRetry",
      "dialogs.plugins.onlyPinned",
      "dialogs.plugins.registryFailClosed",
      "dialogs.plugins.registryUnavailable",
      "dialogs.plugins.retry",
      "dialogs.plugins.searchLabel",
      "dialogs.plugins.searchPlaceholder",
      "dialogs.plugins.settingsHeading",
      "dialogs.plugins.settingsSaveError",
      "dialogs.plugins.signedSavedDisabled",
      "dialogs.plugins.tab.personal",
      "dialogs.plugins.tab.public",
      "dialogs.plugins.title",
      "dialogs.plugins.update.cancel",
      "dialogs.plugins.update.error",
      "dialogs.plugins.update.heading",
      "dialogs.plugins.update.manifestLabel",
      "dialogs.plugins.update.submit",
      "dialogs.plugins.update.submitting",
      "dialogs.plugins.update.updatedFeedback",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("mediaPlayer.")).sort()).toEqual([
      "mediaPlayer.addToQueue",
      "mediaPlayer.autoplayBlocked",
      "mediaPlayer.autoplayEnable",
      "mediaPlayer.defaultFileTitle",
      "mediaPlayer.defaultTrackTitle",
      "mediaPlayer.error.invalidQueueUrl",
      "mediaPlayer.error.invalidUrl",
      "mediaPlayer.error.load",
      "mediaPlayer.error.tooLarge",
      "mediaPlayer.error.uploadFailed",
      "mediaPlayer.file",
      "mediaPlayer.hide",
      "mediaPlayer.loadingAudio",
      "mediaPlayer.loadingVideo",
      "mediaPlayer.nextTrack",
      "mediaPlayer.pause",
      "mediaPlayer.playAction",
      "mediaPlayer.playTitle",
      "mediaPlayer.queue",
      "mediaPlayer.removeFromQueue",
      "mediaPlayer.resizeHint",
      "mediaPlayer.sizeLarge",
      "mediaPlayer.sizeSmall",
      "mediaPlayer.start",
      "mediaPlayer.syncTime",
      "mediaPlayer.title",
      "mediaPlayer.uploadTitle",
      "mediaPlayer.urlPlaceholder",
      "mediaPlayer.volume",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("emojiPicker.")).sort()).toEqual([
      "emojiPicker.category.emotions",
      "emojiPicker.category.foodAnimals",
      "emojiPicker.category.gestures",
      "emojiPicker.category.objectsGames",
      "emojiPicker.category.symbols",
      "emojiPicker.empty",
      "emojiPicker.recent",
      "emojiPicker.searchPlaceholder",
      "emojiPicker.title",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("dialogs.invite.") || key.startsWith("dialogs.customModule.")).sort()).toEqual([
      "dialogs.customModule.activeFallback",
      "dialogs.customModule.close",
      "dialogs.customModule.dismiss",
      "dialogs.customModule.eventsUnavailable",
      "dialogs.customModule.execError",
      "dialogs.customModule.noActions",
      "dialogs.customModule.noHandler",
      "dialogs.customModule.runAction",
      "dialogs.customModule.unboundAction",
      "dialogs.customModule.unsupportedView",
      "dialogs.invite.adminOnly",
      "dialogs.invite.close",
      "dialogs.invite.copy",
      "dialogs.invite.createCode",
      "dialogs.invite.creating",
      "dialogs.invite.description",
      "dialogs.invite.dismiss",
      "dialogs.invite.error.empty",
      "dialogs.invite.error.failed",
      "dialogs.invite.intro",
      "dialogs.invite.newCode",
      "dialogs.invite.title",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("auth.")).sort()).toEqual([
      "auth.captcha.action",
      "auth.captcha.busy",
      "auth.captcha.completeError",
      "auth.captcha.completed",
      "auth.captcha.configError",
      "auth.captcha.expired",
      "auth.captcha.failed",
      "auth.captcha.invalidLink",
      "auth.captcha.loadError",
      "auth.captcha.passed",
      "auth.captcha.preparing",
      "auth.captcha.privacyNote",
      "auth.captcha.prompt",
      "auth.captcha.required",
      "auth.captcha.scriptError",
      "auth.captcha.subtitle",
      "auth.captcha.verifying",
      "auth.captcha.waiting",
      "auth.footer.e2ee",
      "auth.invite.label",
      "auth.login.codeLabel",
      "auth.login.codePlaceholder",
      "auth.passkey.button",
      "auth.passkey.enterPasswordTitle",
      "auth.passkey.enterUsernameInfo",
      "auth.passkey.enterUsernameTitle",
      "auth.passkey.title",
      "auth.passkey.unsupportedInfo",
      "auth.passkey.unsupportedTitle",
      "auth.password.confirmLoginLabel",
      "auth.password.confirmSetupLabel",
      "auth.password.infoNote",
      "auth.password.lengthInvalid",
      "auth.password.loginLabel",
      "auth.password.mismatch",
      "auth.password.setupLabel",
      "auth.session.captchaExpired",
      "auth.session.legacyMigrationConfirmRequired",
      "auth.session.noActiveSessionPqc",
      "auth.session.passkeyCancelled",
      "auth.session.passkeyEnterUsername",
      "auth.session.passkeyFailed",
      "auth.session.passkeyUnsupported",
      "auth.setup.label",
      "auth.setup.placeholder",
      "auth.submit.createTotp",
      "auth.submit.loading",
      "auth.submit.login",
      "auth.subtitle",
      "auth.tabs.invite",
      "auth.tabs.label",
      "auth.tabs.login",
      "auth.tabs.setup",
      "auth.totp.back",
      "auth.totp.codeLabel",
      "auth.totp.codePlaceholder",
      "auth.totp.confirm",
      "auth.totp.copyAria",
      "auth.totp.copyFailed",
      "auth.totp.copyTitle",
      "auth.totp.description",
      "auth.totp.qrAlt",
      "auth.totp.title",
      "auth.totp.verifying",
      "auth.totpReset.codePlaceholder",
      "auth.totpReset.confirmButton",
      "auth.totpReset.confirmFailed",
      "auth.totpReset.confirming",
      "auth.totpReset.copyKey",
      "auth.totpReset.description",
      "auth.totpReset.invalidCode",
      "auth.totpReset.loading",
      "auth.totpReset.retry",
      "auth.totpReset.secretLabel",
      "auth.totpReset.setupFailed",
      "auth.totpReset.title",
      "auth.username.label",
      "auth.username.placeholder",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("call.")).sort()).toEqual([
      "call.common.decline",
      "call.common.hide",
      "call.controls.camOff",
      "call.controls.camOn",
      "call.controls.camera",
      "call.controls.deafened",
      "call.controls.end",
      "call.controls.label",
      "call.controls.leave",
      "call.controls.mic",
      "call.controls.muteMic",
      "call.controls.muteRoom",
      "call.controls.muteSound",
      "call.controls.p2pFiles",
      "call.controls.quality",
      "call.controls.screen",
      "call.controls.screenShare",
      "call.controls.screenStart",
      "call.controls.screenStop",
      "call.controls.settings",
      "call.controls.settingsTitle",
      "call.controls.sound",
      "call.controls.unmuteMic",
      "call.controls.unmuteRoom",
      "call.controls.unmuteSound",
      "call.diag.audioBlocked",
      "call.diag.deafened",
      "call.diag.e2eeDecryptFailures",
      "call.diag.iceDisconnected",
      "call.diag.iceFailed",
      "call.diag.noInboundAudio",
      "call.duration",
      "call.e2eeRejection.browserUnsupported",
      "call.e2eeRejection.disabledFeature",
      "call.e2eeRejection.unsupportedVersion",
      "call.footer.dtlsSrtp",
      "call.footer.e2eeActive",
      "call.footer.packetLoss",
      "call.footer.returnToChat",
      "call.header.detach",
      "call.header.hidePip",
      "call.header.move",
      "call.header.moveHint",
      "call.header.returnToChat",
      "call.header.stats",
      "call.header.statsHide",
      "call.header.statsShow",
      "call.hiddenBar.endCall",
      "call.hiddenBar.jump",
      "call.hiddenBar.leaveChannel",
      "call.hiddenBar.micShort",
      "call.hiddenBar.mutedShort",
      "call.hiddenBar.region",
      "call.hiddenBar.showPip",
      "call.ice.checking.hint",
      "call.ice.checking.label",
      "call.ice.closed.hint",
      "call.ice.closed.label",
      "call.ice.connected.hint",
      "call.ice.connected.label",
      "call.ice.disconnected.hint",
      "call.ice.disconnected.label",
      "call.ice.failed.hint",
      "call.ice.failed.label",
      "call.ice.new.hint",
      "call.ice.new.label",
      "call.ice.unknown.hint",
      "call.ice.unknown.label",
      "call.incoming.acceptE2ee",
      "call.incoming.answer",
      "call.incoming.audioCall",
      "call.incoming.e2eeAuto",
      "call.incoming.inCall",
      "call.incoming.inVoiceRoom",
      "call.incoming.participantFallback",
      "call.incoming.protectedE2ee",
      "call.incoming.protectedP2p",
      "call.incoming.switchFromCall",
      "call.incoming.switchFromVoice",
      "call.incoming.title",
      "call.incoming.titleReplace",
      "call.incoming.videoCall",
      "call.incoming.withVideo",
      "call.incoming.withVideoE2ee",
      "call.mgr.acceptCallError",
      "call.mgr.callMovedOtherDevice",
      "call.mgr.cameraEnableFailed",
      "call.mgr.cameraSwitchBusy",
      "call.mgr.cameraUnavailableAudioOnly",
      "call.mgr.claimedOtherDevice",
      "call.mgr.deviceSwitchBusy",
      "call.mgr.deviceSwitchFailed",
      "call.mgr.deviceSwitchFatal",
      "call.mgr.deviceSwitchTargetCam",
      "call.mgr.deviceSwitchTargetMic",
      "call.mgr.deviceTempOnly",
      "call.mgr.deviceWrongTrack",
      "call.mgr.devicesReadError",
      "call.mgr.devicesUnavailableListenOnly",
      "call.mgr.devicesUnsupported",
      "call.mgr.e2eeConfirmTimeout",
      "call.mgr.e2eeEnableFailed",
      "call.mgr.e2eeEnabledUnsupportedBrowser",
      "call.mgr.e2eeNoEncodedTransform",
      "call.mgr.e2eeNoRoomKey",
      "call.mgr.e2eeNoVideoTransceiver",
      "call.mgr.e2eeOutsideBrowser",
      "call.mgr.e2eeStopped",
      "call.mgr.e2eeVp8NegotiateFailed",
      "call.mgr.e2eeVp8Required",
      "call.mgr.e2eeVp8Unsupported",
      "call.mgr.e2eeWorkerCreateError",
      "call.mgr.e2eeWorkerError",
      "call.mgr.leftVoiceForP2p",
      "call.mgr.noGetUserMedia",
      "call.mgr.noRoomKeyForCall",
      "call.mgr.notifyAnswerBody",
      "call.mgr.notifyIncoming",
      "call.mgr.notifySecondIncoming",
      "call.mgr.notifySwitchBody",
      "call.mgr.p2pLostReconnect",
      "call.mgr.p2pOpenChannelFailed",
      "call.mgr.p2pRequestFailed",
      "call.mgr.peerConfirmedIncompatibleE2ee",
      "call.mgr.peerE2eeMismatch",
      "call.mgr.peerLeftVoiceP2pStopped",
      "call.mgr.peerNoE2eeV4",
      "call.mgr.restartItem.camera",
      "call.mgr.restartItem.mediaE2ee",
      "call.mgr.restartItem.microphone",
      "call.mgr.restartItem.stereo",
      "call.mgr.restartItem.videoCodec",
      "call.mgr.restartNotice",
      "call.mgr.screenNoTrack",
      "call.mgr.screenSdpFailed",
      "call.mgr.screenStartFailed",
      "call.mgr.screenStopUnavailable",
      "call.mgr.screenSyncUnavailable",
      "call.mgr.selectPeerForP2p",
      "call.mgr.sfuDisabled",
      "call.mgr.sfuError",
      "call.mgr.sfuLostReconnect",
      "call.mgr.signalSendFailed",
      "call.mgr.startCallError",
      "call.mgr.switchedP2pCall",
      "call.mgr.unknownError",
      "call.mgr.voiceClosedByServer",
      "call.mgr.voiceDisconnectedAdmin",
      "call.mgr.voiceJoinFailed",
      "call.mgr.voiceMixedE2eeOff",
      "call.mgr.voiceMixedE2eeOn",
      "call.mgr.voiceReconnecting",
      "call.mgr.voiceRoomError",
      "call.mgr.voiceRoomErrorDefault",
      "call.mgr.voiceSessionMoved",
      "call.mgr.wsDisconnected",
      "call.p2pConsent.accept",
      "call.p2pConsent.body",
      "call.p2pConsent.label",
      "call.participant.speaking",
      "call.participant.speakingLower",
      "call.peer.directP2p",
      "call.peer.fallback",
      "call.peer.fallbackLower",
      "call.popover.allSettings",
      "call.popover.audioBitrate",
      "call.popover.audioOutput",
      "call.popover.cameraRes",
      "call.popover.close",
      "call.popover.peerVolume",
      "call.popover.screenFps",
      "call.popover.screenRes",
      "call.popover.speakerNumber",
      "call.popover.title",
      "call.popover.videoBitrate",
      "call.reconnect.action",
      "call.reconnect.body",
      "call.reconnect.p2pCall",
      "call.reconnect.title",
      "call.scope.p2p",
      "call.scope.sfu",
      "call.screen.fullscreenHint",
      "call.screen.title",
      "call.self.label",
      "call.self.micOff",
      "call.self.micOn",
      "call.self.speaking",
      "call.stage.calling",
      "call.stage.connected",
      "call.stage.connecting",
      "call.stage.failed",
      "call.stage.reconnecting",
      "call.stream.number",
      "call.telemetry.bitrate",
      "call.telemetry.codec",
      "call.telemetry.loss",
      "call.telemetry.ping",
      "call.telemetry.resolution",
      "call.title.p2pVideo",
      "call.title.p2pVoice",
      "call.title.voiceChannel",
      "call.transfer.accept",
      "call.transfer.close",
      "call.transfer.description",
      "call.transfer.empty",
      "call.transfer.incomingFile",
      "call.transfer.noRecipients",
      "call.transfer.pickFiles",
      "call.transfer.receiving",
      "call.transfer.recipient",
      "call.transfer.recipientGroup",
      "call.transfer.recipientSelect",
      "call.transfer.selectedFiles",
      "call.transfer.send",
      "call.transfer.sending",
      "call.transfer.stop",
      "call.units.kbps",
      "call.units.mbps",
      "call.units.ms",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("workspace.notice.")).sort()).toEqual([
      "workspace.notice.channelCreated",
      "workspace.notice.copied",
      "workspace.notice.drop",
      "workspace.notice.moduleUiUnavailable",
      "workspace.notice.reconnecting",
      "workspace.notice.settingsSaved",
      "workspace.notice.voiceCreated",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("workspace.rail.")).sort()).toEqual([
      "workspace.rail.commands",
      "workspace.rail.filesTitle",
      "workspace.rail.functions",
      "workspace.rail.home",
      "workspace.rail.homeTitle",
      "workspace.rail.module",
      "workspace.rail.openModule",
      "workspace.rail.pinned",
      "workspace.rail.plugins",
      "workspace.rail.quickNavigation",
      "workspace.rail.sections",
      "workspace.rail.unpinModule",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("workspace.header.") || key.startsWith("dialogs.pins.")).sort()).toEqual([
      "dialogs.pins.count",
      "dialogs.pins.empty",
      "dialogs.pins.footer",
      "workspace.header.closeMenu",
      "workspace.header.general",
      "workspace.header.openMenu",
      "workspace.header.rightPane",
      "workspace.header.searchChannel",
      "workspace.header.searchDM",
      "workspace.header.tabs",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("workspace.nav.")).sort()).toEqual([
      "workspace.nav.changeStatus",
      "workspace.nav.channels",
      "workspace.nav.collapse",
      "workspace.nav.createText",
      "workspace.nav.createVoice",
      "workspace.nav.direct",
      "workspace.nav.files",
      "workspace.nav.filter",
      "workspace.nav.label",
      "workspace.nav.microphoneOff",
      "workspace.nav.placeholder",
      "workspace.nav.plugins",
      "workspace.nav.screenSharing",
      "workspace.nav.search",
      "workspace.nav.soundOff",
      "workspace.nav.status",
      "workspace.nav.statusIdle",
      "workspace.nav.text",
      "workspace.nav.voice",
      "workspace.nav.voiceCollapse",
      "workspace.nav.voiceCount",
      "workspace.nav.voiceExpand",
      "workspace.nav.voiceJoin",
      "workspace.nav.voiceOpen",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("dialogs.deleteMessage.") || key.startsWith("dialogs.copyFallback.") || key === "workspace.notice.copied").sort()).toEqual([
      "dialogs.copyFallback.close",
      "dialogs.copyFallback.description",
      "dialogs.copyFallback.footer",
      "dialogs.copyFallback.label",
      "dialogs.copyFallback.title",
      "dialogs.deleteMessage.cancel",
      "dialogs.deleteMessage.close",
      "dialogs.deleteMessage.description",
      "dialogs.deleteMessage.footer",
      "dialogs.deleteMessage.title",
      "workspace.notice.copied",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("workspace.context.")).sort()).toEqual([
      "workspace.context.actions",
      "workspace.context.channelNoticeDisabled",
      "workspace.context.channelNoticeEnabled",
      "workspace.context.copyDisplayName",
      "workspace.context.copyName",
      "workspace.context.copyText",
      "workspace.context.delete",
      "workspace.context.edit",
      "workspace.context.joinVoice",
      "workspace.context.leaveVoice",
      "workspace.context.mute",
      "workspace.context.open",
      "workspace.context.participants",
      "workspace.context.pin",
      "workspace.context.pins",
      "workspace.context.reaction",
      "workspace.context.reactions",
      "workspace.context.reply",
      "workspace.context.replyThread",
      "workspace.context.search",
      "workspace.context.unpin",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("markdown.")).sort()).toEqual([
      "markdown.copyCode",
      "markdown.gif.loading",
      "markdown.gif.open",
      "markdown.youtube.open",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("workspace.body.")).sort()).toEqual(["workspace.body.call", "workspace.body.poll"]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("workspace.receipt.") || key.startsWith("workspace.message.")).sort()).toEqual([
      "workspace.message.actions",
      "workspace.message.deleteFailed",
      "workspace.message.edited",
      "workspace.message.openImage",
      "workspace.message.pinned",
      "workspace.message.replyFallback",
      "workspace.message.replyLine",
      "workspace.message.retry",
      "workspace.receipt.failed",
      "workspace.receipt.read",
      "workspace.receipt.sending",
      "workspace.receipt.sent",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("workspace.history.")).sort()).toEqual([
      "workspace.history.empty",
      "workspace.history.label",
      "workspace.history.load",
      "workspace.history.loading",
      "workspace.history.scroll",
      "workspace.history.typing",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("workspace.roster.")).sort()).toEqual([
      "workspace.roster.call",
      "workspace.roster.description",
      "workspace.roster.empty",
      "workspace.roster.fallback",
      "workspace.roster.group",
      "workspace.roster.heading",
      "workspace.roster.hide",
      "workspace.roster.hidePanel",
      "workspace.roster.search",
      "workspace.roster.show",
      "workspace.roster.title",
      "workspace.roster.total",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("workspace.slash.")).sort()).toEqual([
      "workspace.slash.board",
      "workspace.slash.cipher",
      "workspace.slash.clear",
      "workspace.slash.doodoo",
      "workspace.slash.goyda",
      "workspace.slash.help",
      "workspace.slash.kanban",
      "workspace.slash.megadoodoo",
      "workspace.slash.music",
      "workspace.slash.pee",
      "workspace.slash.poll",
      "workspace.slash.remind",
      "workspace.slash.shrug",
      "workspace.slash.silent",
      "workspace.slash.soundpad",
      "workspace.slash.task",
      "workspace.slash.todo",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("workspace.dm.") || key.startsWith("workspace.presence.")).sort()).toEqual([
      "workspace.dm.about",
      "workspace.dm.allFiles",
      "workspace.dm.bio",
      "workspace.dm.call",
      "workspace.dm.close",
      "workspace.dm.description",
      "workspace.dm.direct",
      "workspace.dm.dismiss",
      "workspace.dm.files",
      "workspace.dm.footer",
      "workspace.dm.hide",
      "workspace.dm.mute",
      "workspace.dm.noFiles",
      "workspace.dm.noticeDisabled",
      "workspace.dm.noticeEnabled",
      "workspace.dm.pinned",
      "workspace.dm.show",
      "workspace.dm.title",
      "workspace.dm.unmute",
      "workspace.dm.video",
      "workspace.presence.dnd",
      "workspace.presence.idle",
      "workspace.presence.offline",
      "workspace.presence.online",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("workspace.composer.")).sort()).toEqual([
      "workspace.composer.cancel",
      "workspace.composer.commands",
      "workspace.composer.edit",
      "workspace.composer.emoji",
      "workspace.composer.label",
      "workspace.composer.placeholder",
      "workspace.composer.quiet",
      "workspace.composer.quietOff",
      "workspace.composer.quietOn",
      "workspace.composer.reply",
      "workspace.composer.replyFallback",
      "workspace.composer.send",
      "workspace.composer.sendQuiet",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("workspace.attachments.") || key.startsWith("workspace.download.") || key.startsWith("workspace.upload.")).sort()).toEqual([
      "workspace.attachments.attachTitle",
      "workspace.attachments.caption",
      "workspace.attachments.label",
      "workspace.attachments.remove",
      "workspace.attachments.removeTitle",
      "workspace.attachments.sending",
      "workspace.download.decrypting",
      "workspace.download.done",
      "workspace.download.error",
      "workspace.download.pending",
      "workspace.upload.dismiss",
      "workspace.upload.done",
      "workspace.upload.error",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("transfer.") || key.startsWith("units.bytes.")).sort()).toEqual([
      "transfer.label",
      "transfer.phase.compressing",
      "transfer.phase.decrypting",
      "transfer.phase.done",
      "transfer.phase.downloading",
      "transfer.phase.encrypting",
      "transfer.phase.error",
      "transfer.phase.uploading",
      "units.bytes.b",
      "units.bytes.gib",
      "units.bytes.kib",
      "units.bytes.mib",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("dialogs.files.")).sort()).toEqual([
      "dialogs.files.add",
      "dialogs.files.allChannels",
      "dialogs.files.channel",
      "dialogs.files.channel.current",
      "dialogs.files.channel.dm",
      "dialogs.files.channel.private",
      "dialogs.files.clearChannel",
      "dialogs.files.close",
      "dialogs.files.count",
      "dialogs.files.deletedSuffix",
      "dialogs.files.description",
      "dialogs.files.description.filtered",
      "dialogs.files.description.loading",
      "dialogs.files.dismiss",
      "dialogs.files.download",
      "dialogs.files.downloading",
      "dialogs.files.empty",
      "dialogs.files.filter",
      "dialogs.files.filter.all",
      "dialogs.files.filter.archive",
      "dialogs.files.filter.document",
      "dialogs.files.filter.image",
      "dialogs.files.jump",
      "dialogs.files.list",
      "dialogs.files.placeholder",
      "dialogs.files.preview.binary",
      "dialogs.files.preview.decryptError",
      "dialogs.files.preview.deleted",
      "dialogs.files.preview.error",
      "dialogs.files.preview.image",
      "dialogs.files.preview.label",
      "dialogs.files.preview.loadError",
      "dialogs.files.preview.loading",
      "dialogs.files.preview.select",
      "dialogs.files.preview.title",
      "dialogs.files.save",
      "dialogs.files.search",
      "dialogs.files.sort",
      "dialogs.files.sort.name",
      "dialogs.files.sort.recent",
      "dialogs.files.sort.size",
      "dialogs.files.title",
      "dialogs.files.uploading",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("dialogs.gif.")).sort()).toEqual([
      "dialogs.gif.close",
      "dialogs.gif.description",
      "dialogs.gif.dismiss",
      "dialogs.gif.empty",
      "dialogs.gif.error",
      "dialogs.gif.fallbackTitle",
      "dialogs.gif.footer",
      "dialogs.gif.list",
      "dialogs.gif.loading",
      "dialogs.gif.local",
      "dialogs.gif.placeholder",
      "dialogs.gif.search",
      "dialogs.gif.send",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("dialogs.createChannel.")).sort()).toEqual([
      "dialogs.createChannel.cancel",
      "dialogs.createChannel.capacity",
      "dialogs.createChannel.close",
      "dialogs.createChannel.description",
      "dialogs.createChannel.footer.text",
      "dialogs.createChannel.footer.voice",
      "dialogs.createChannel.kind",
      "dialogs.createChannel.kind.text",
      "dialogs.createChannel.kind.voice",
      "dialogs.createChannel.name",
      "dialogs.createChannel.placeholder.text",
      "dialogs.createChannel.placeholder.voice",
      "dialogs.createChannel.saving",
      "dialogs.createChannel.submit",
      "dialogs.createChannel.title.text",
      "dialogs.createChannel.title.voice",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("dialogs.voiceRoom.")).sort()).toEqual([
      "dialogs.voiceRoom.close",
      "dialogs.voiceRoom.description",
      "dialogs.voiceRoom.dismiss",
      "dialogs.voiceRoom.empty",
      "dialogs.voiceRoom.footer",
      "dialogs.voiceRoom.join",
      "dialogs.voiceRoom.self",
      "dialogs.voiceRoom.title",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("dialogs.mediaViewer.")).sort()).toEqual([
      "dialogs.mediaViewer.close",
      "dialogs.mediaViewer.description",
      "dialogs.mediaViewer.dismiss",
      "dialogs.mediaViewer.download",
      "dialogs.mediaViewer.title",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("dialogs.thread.")).sort()).toEqual([
      "dialogs.thread.close",
      "dialogs.thread.description",
      "dialogs.thread.dismiss",
      "dialogs.thread.empty",
      "dialogs.thread.encryption",
      "dialogs.thread.label",
      "dialogs.thread.placeholder",
      "dialogs.thread.reply",
      "dialogs.thread.sending",
      "dialogs.thread.title",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("preview.")).sort()).toEqual([
      "preview.call",
      "preview.file",
      "preview.peer.member",
      "preview.peer.unknown",
      "preview.poll",
      "preview.todo",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("palette.")).sort()).toEqual([
      "palette.action.files.detail",
      "palette.action.files.title",
      "palette.action.gif.detail",
      "palette.action.gif.title",
      "palette.action.invite.detail",
      "palette.action.invite.title",
      "palette.action.plugins.detail",
      "palette.action.plugins.title",
      "palette.action.profile.detail",
      "palette.action.quiet.detail",
      "palette.action.quiet.off",
      "palette.action.quiet.on",
      "palette.action.search.detail",
      "palette.action.search.title",
      "palette.action.settings.detail",
      "palette.action.settings.title",
      "palette.action.shortcuts.detail",
      "palette.channel.dm.detail",
      "palette.channel.text.detail",
      "palette.channel.voice.count",
      "palette.channel.voice.join",
      "palette.group.actions",
      "palette.group.dm",
      "palette.group.plugins",
      "palette.group.text",
      "palette.group.voice",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("dialogs.palette.")).sort()).toEqual([
      "dialogs.palette.close",
      "dialogs.palette.count",
      "dialogs.palette.empty",
      "dialogs.palette.hint.close",
      "dialogs.palette.hint.open",
      "dialogs.palette.hint.select",
      "dialogs.palette.noResults",
      "dialogs.palette.placeholder",
      "dialogs.palette.query",
      "dialogs.palette.results",
      "dialogs.palette.title",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("dialogs.search.")).sort()).toEqual([
      "dialogs.search.cancel",
      "dialogs.search.close",
      "dialogs.search.count",
      "dialogs.search.empty",
      "dialogs.search.filter",
      "dialogs.search.filter.all",
      "dialogs.search.filter.attachment",
      "dialogs.search.filter.text",
      "dialogs.search.go",
      "dialogs.search.idle",
      "dialogs.search.member",
      "dialogs.search.placeholder",
      "dialogs.search.query",
      "dialogs.search.results",
      "dialogs.search.title",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("dialogs.profile.")).sort()).toEqual([
      "dialogs.profile.bio",
      "dialogs.profile.bio.placeholder",
      "dialogs.profile.cancel",
      "dialogs.profile.close",
      "dialogs.profile.description",
      "dialogs.profile.group",
      "dialogs.profile.name",
      "dialogs.profile.presence.dnd",
      "dialogs.profile.presence.idle",
      "dialogs.profile.presence.online",
      "dialogs.profile.role.admin",
      "dialogs.profile.role.member",
      "dialogs.profile.save",
      "dialogs.profile.saving",
      "dialogs.profile.security",
      "dialogs.profile.status",
      "dialogs.profile.status.placeholder",
      "dialogs.profile.title",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("dialogs.shortcuts.")).sort()).toEqual([
      "dialogs.shortcuts.close",
      "dialogs.shortcuts.context",
      "dialogs.shortcuts.description",
      "dialogs.shortcuts.desktop",
      "dialogs.shortcuts.dismiss",
      "dialogs.shortcuts.escape",
      "dialogs.shortcuts.palette",
      "dialogs.shortcuts.pip",
      "dialogs.shortcuts.pip.keys",
      "dialogs.shortcuts.ptt",
      "dialogs.shortcuts.ptt.keys",
      "dialogs.shortcuts.resize",
      "dialogs.shortcuts.resize.keys",
      "dialogs.shortcuts.send",
      "dialogs.shortcuts.title",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("layout.grip.")).sort()).toEqual([
      "layout.grip.call",
      "layout.grip.dm",
      "layout.grip.draft",
      "layout.grip.files",
      "layout.grip.nav",
      "layout.grip.percent",
      "layout.grip.pixels",
      "layout.grip.rail",
      "layout.grip.roster",
      "layout.grip.settings",
      "layout.grip.tooltip",
      "layout.grip.window.bottom",
      "layout.grip.window.east",
      "layout.grip.window.top",
      "layout.grip.window.west",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("settings.monitor.")).sort()).toEqual([
      "settings.monitor.availability",
      "settings.monitor.description",
      "settings.monitor.empty",
      "settings.monitor.export",
      "settings.monitor.logLevel.debug",
      "settings.monitor.logLevel.production",
      "settings.monitor.logLevel.verbose",
      "settings.monitor.logs",
      "settings.monitor.online",
      "settings.monitor.packetLoss",
      "settings.monitor.reconnecting",
      "settings.monitor.rtt",
      "settings.monitor.sparkline.ms",
      "settings.monitor.sparkline.percent",
      "settings.monitor.title",
      "settings.monitor.uptime",
      "settings.monitor.uptime.days",
      "settings.monitor.uptime.hours",
      "settings.monitor.uptime.minutes",
      "settings.monitor.version",
      "settings.monitor.versions",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("settings.securityV2.")).sort()).toEqual([
      "settings.securityV2.audit.empty",
      "settings.securityV2.audit.hide",
      "settings.securityV2.audit.show",
      "settings.securityV2.passkey.add",
      "settings.securityV2.passkey.added",
      "settings.securityV2.passkey.cancelled",
      "settings.securityV2.passkey.clientUpdateRequired",
      "settings.securityV2.passkey.delete",
      "settings.securityV2.passkey.deleteHttp",
      "settings.securityV2.passkey.details",
      "settings.securityV2.passkey.error",
      "settings.securityV2.passkey.http",
      "settings.securityV2.passkey.name",
      "settings.securityV2.passkey.noAttestationObject",
      "settings.securityV2.passkey.proofUnavailable",
      "settings.securityV2.passkey.serverUpdateRequired",
      "settings.securityV2.passkey.title",
      "settings.securityV2.passkey.unsupported",
      "settings.securityV2.pqc.activate",
      "settings.securityV2.pqc.error",
      "settings.securityV2.pqc.help",
      "settings.securityV2.pqc.http",
      "settings.securityV2.pqc.registered",
      "settings.securityV2.pqc.saved",
      "settings.securityV2.pqc.title",
      "settings.securityV2.recovery.copied",
      "settings.securityV2.recovery.copy",
      "settings.securityV2.recovery.count",
      "settings.securityV2.recovery.error",
      "settings.securityV2.recovery.generate",
      "settings.securityV2.recovery.help",
      "settings.securityV2.recovery.http",
      "settings.securityV2.recovery.title",
      "settings.securityV2.recovery.warning",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("settings.security.")).sort()).toEqual([
      "settings.security.account",
      "settings.security.current",
      "settings.security.description",
      "settings.security.device",
      "settings.security.devices",
      "settings.security.error.http",
      "settings.security.error.invalid",
      "settings.security.error.load",
      "settings.security.localKey",
      "settings.security.logout",
      "settings.security.logout.help",
      "settings.security.refresh",
      "settings.security.revoke",
      "settings.security.roomKey",
      "settings.security.rotate",
      "settings.security.rotating",
      "settings.security.sessions",
      "settings.security.title",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("settings.media.")).sort()).toEqual([
      "settings.media.camera",
      "settings.media.camera.help",
      "settings.media.codec",
      "settings.media.codec.auto",
      "settings.media.codec.help",
      "settings.media.description",
      "settings.media.device.camera",
      "settings.media.device.default",
      "settings.media.device.microphone",
      "settings.media.device.output",
      "settings.media.e2ee",
      "settings.media.e2ee.help",
      "settings.media.echo",
      "settings.media.echo.help",
      "settings.media.microphone",
      "settings.media.microphone.help",
      "settings.media.output",
      "settings.media.output.help",
      "settings.media.ptt",
      "settings.media.ptt.capture",
      "settings.media.ptt.changeKey",
      "settings.media.ptt.help",
      "settings.media.ptt.space",
      "settings.media.screenAudio",
      "settings.media.screenAudio.help",
      "settings.media.sfu",
      "settings.media.sfu.help",
      "settings.media.title",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("settings.shell.")).sort()).toEqual([
      "settings.shell.autosave",
      "settings.shell.categories",
      "settings.shell.close",
      "settings.shell.description",
      "settings.shell.saved",
      "settings.shell.tab.mcp",
      "settings.shell.tab.media",
      "settings.shell.tab.monitor",
      "settings.shell.tab.security",
      "settings.shell.title",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("settings.appearance.")).sort()).toEqual([
      "settings.appearance.compact",
      "settings.appearance.compact.help",
      "settings.appearance.description",
      "settings.appearance.layout.hint",
      "settings.appearance.layout.reset",
      "settings.appearance.layout.restored",
      "settings.appearance.layout.title",
      "settings.appearance.seasonal",
      "settings.appearance.seasonal.help",
      "settings.appearance.smoothScroll",
      "settings.appearance.smoothScroll.help",
      "settings.appearance.title",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("settings.notifications."))).toHaveLength(17);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("settings.messages.")).sort()).toEqual([
      "settings.messages.description",
      "settings.messages.enterToSend",
      "settings.messages.enterToSend.help",
      "settings.messages.quietByDefault",
      "settings.messages.quietByDefault.help",
      "settings.messages.title",
    ]);
    expect(Object.keys(LEGACY_RUSSIAN).sort()).toEqual(Object.keys(CORE_ENGLISH).sort());
    for (const key of Object.keys(CORE_ENGLISH) as CoreMessageKey[]) {
      expect(CORE_ENGLISH[key].trim()).not.toBe("");
      expect(CORE_ENGLISH[key]).not.toMatch(/[А-Яа-яЁё]/u);
      expect(createCoreMessageLookup("ru", {ru: LEGACY_RUSSIAN})(key)).toBe(LEGACY_RUSSIAN[key]);
      expect(createCoreMessageLookup("en")(key)).toBe(CORE_ENGLISH[key]);
    }
    expect(Object.isFrozen(CORE_ENGLISH)).toBe(true);
  });
  it("checks every embedded message against the restricted placeholder grammar", () => {
    for (const key of Object.keys(CORE_ENGLISH) as CoreMessageKey[]) {
      const english = CORE_ENGLISH[key];
      const names = corePlaceholderNames(english);
      expect(names, key).not.toBeNull();
      expect(new Set(names).size, key).toBe(names?.length);
      expect(matchingCorePlaceholders(english, LEGACY_RUSSIAN[key]), key).toBe(true);
    }
  });
  it("distinguishes malformed, missing, additional and repeated placeholders", () => {
    const reference = "{first} of {total}";
    expect(matchingCorePlaceholders(reference, "{total} / {first}")).toBe(true);
    expect(matchingCorePlaceholders("Plain", "Text")).toBe(true);
    for (const invalid of ["{first}", "{first} {total} {total}", "{first} {unknown}", "{{first}} {total}", "{first} {total", "{first} {total} }", "{first} { total }", "{first} {total} {0}"]) {
      expect(matchingCorePlaceholders(reference, invalid), invalid).toBe(false);
    }
    expect(matchingCorePlaceholders("{broken", "{broken")).toBe(false);
    expect(matchingCorePlaceholders("Plain", "{unexpected}")).toBe(false);
  });
  it("localizes resize values and reset tooltip without changing the numeric value", () => {
    const t = createCoreMessageLookup("ja", {ja: {"layout.grip.nav": "チャット幅", "layout.grip.pixels": "{value} ピクセル"}});
    expect(formatCoreMessage(t, "layout.grip.pixels", {value: 300})).toBe("300 ピクセル");
    expect(formatCoreMessage(t, "layout.grip.percent", {value: 46})).toBe("46%");
    expect(formatCoreMessage(t, "layout.grip.tooltip", {label: t("layout.grip.nav")})).toBe("チャット幅 · Double-click to reset");
  });
  it("preserves monitor values and falls back on invalid localized telemetry templates", () => {
    const t = createCoreMessageLookup("ja", {ja: {"settings.monitor.sparkline.ms": "平均 {average}、現在 {latest} ms", "settings.monitor.versions": "{server}"}});
    expect(formatCoreMessage(t, "settings.monitor.sparkline.ms", {latest: "23", average: "18"})).toBe("平均 18、現在 23 ms");
    expect(formatCoreMessage(t, "settings.monitor.versions", {server: "3.0.0-rc.1", client: "2.3.0"})).toBe("v3.0.0-rc.1 (client v2.3.0)");
    expect(formatCoreMessage(t, "settings.monitor.uptime.days", {days: 1, hours: 2})).toBe("1d 2h");
  });
  it("binds date formatting to the effective canonical locale", () => {
    const date = new Date("2026-12-09T12:34:56Z");
    const ja = createCoreMessageLookup("JA-jp");
    expect(ja.locale).toBe("ja-JP");
    expect(formatCoreDateTime(ja, date)).toBe(date.toLocaleString("ja-JP"));
    expect(formatCoreDateTime(createCoreMessageLookup("ru"), date)).toBe(date.toLocaleString("ru-RU"));
    expect(formatCoreDateTime(createCoreMessageLookup("bad/path"), date)).toBe(date.toLocaleString("en"));
    expect(formatCoreDateTime(createCoreMessageLookup("zz"), date)).toBe(date.toLocaleString("en"));
  });
  it("preserves every required security parameter and does not recursively interpolate user text", () => {
    const key = "settings.security.sessions";
    const params = {count: 2, id: "device-{count}"};
    const lookup = (pattern: string) => createCoreMessageLookup("ja", {ja: {[key]: pattern}});
    expect(formatCoreMessage(lookup("{id} · {count} セッション"), key, params)).toBe("device-{count} · 2 セッション");
    for (const invalid of ["{id}", "{count} {count} {id}", "{id} {count} {other}", "{{id}} {count}"]) {
      expect(formatCoreMessage(lookup(invalid), key, params)).toBe("Sessions: 2 · device-{count}");
    }
    expect(formatCoreMessage(createCoreMessageLookup("en"), "settings.security.account", {username: "{count}"})).toBe("Current account: @{count}");
  });
  it("formats numbered device labels with a strict single placeholder and English fallback", () => {
    const key = "settings.media.device.microphone";
    expect(formatNumberedDeviceLabel(createCoreMessageLookup("en"), key, 2)).toBe("Microphone 2");
    expect(formatNumberedDeviceLabel(createCoreMessageLookup("ru", {ru: LEGACY_RUSSIAN}), key, 2)).toBe("Микрофон 2");
    expect(formatNumberedDeviceLabel(createCoreMessageLookup("ja", {ja: {[key]: "{number} 番のマイク"}}), key, 2)).toBe("2 番のマイク");
    for (const invalid of ["Missing", "{number} {number}", "{other}", "{number} {other}"]) {
      expect(formatNumberedDeviceLabel(createCoreMessageLookup("ja", {ja: {[key]: invalid}}), key, 2)).toBe("Microphone 2");
    }
  });
  it("resolves settings shell status and accessibility labels independently", () => {
    const t = createCoreMessageLookup("ja", {ja: {"settings.shell.close": "設定を閉じる", "settings.shell.saved": "保存済み"}});
    expect(t("settings.shell.close")).toBe("設定を閉じる");
    expect(t("settings.shell.saved")).toBe("保存済み");
    expect(t("settings.shell.autosave")).toBe("Autosave");
    expect(t("settings.shell.categories")).toBe("Settings categories");
  });
  it("resolves both layout reset states with per-key fallback", () => {
    const t = createCoreMessageLookup("ja", {ja: {"settings.appearance.layout.restored": "既定のサイズに戻しました。"}});
    expect(t("settings.appearance.layout.hint")).toBe("Drag a boundary. Double-click to restore its default size.");
    expect(t("settings.appearance.layout.restored")).toBe("既定のサイズに戻しました。");
  });
  it("resolves Messages translations independently with English fallback", () => {
    const t = createCoreMessageLookup("ja", {ja: {"settings.messages.title": "メッセージ"}});
    expect(t("settings.messages.title")).toBe("メッセージ");
    expect(t("settings.messages.quietByDefault")).toBe("Send silently by default");
    expect(t("settings.messages.enterToSend.help")).toBe("Shift + Enter inserts a line break.");
  });
  it("uses only the supplied Core catalog, with per-key English fallback", () => {
    const t = createCoreMessageLookup("ja", {ja: {"settings.notifications.title":"通知"}});
    expect(t("settings.notifications.title")).toBe("通知");
    expect(t("settings.notifications.callMode.always")).toBe("Always");
    expect(createCoreMessageLookup("ja-JP", {ja: {"settings.notifications.title":"通知"}})("settings.notifications.title")).toBe("Notifications");
    expect(() => t("plugin.example" as CoreMessageKey)).toThrow("Missing required English message");
  });
});


it("formats search counts with exact placeholders and English fallback", () => {
  const ja = createCoreMessageLookup("ja", {ja: {"dialogs.search.count": "{count} 件"}});
  expect(formatCoreMessage(ja, "dialogs.search.count", {count: 40})).toBe("40 件");
  expect(formatCoreMessage(createCoreMessageLookup("ja", {ja: {"dialogs.search.count": "{other}"}}), "dialogs.search.count", {count: 0})).toBe("Found: 0");
  expect(formatCoreMessage(createCoreMessageLookup("ru", {ru: LEGACY_RUSSIAN}), "dialogs.search.count", {count: 1})).toBe("Найдено: 1");
});


it("formats palette counts with strict placeholders and English fallback", () => {
  const ja = createCoreMessageLookup("ja", {ja: {"dialogs.palette.count": "{count} 件"}});
  expect(formatCoreMessage(ja, "dialogs.palette.count", {count: 18})).toBe("18 件");
  expect(formatCoreMessage(createCoreMessageLookup("ja", {ja: {"dialogs.palette.count": "{invalid}"}}), "dialogs.palette.count", {count: 2})).toBe("Found: 2");
  expect(formatCoreMessage(createCoreMessageLookup("ru", {ru: LEGACY_RUSSIAN}), "dialogs.palette.count", {count: 1})).toBe("Найдено: 1");
});


it("formats palette voice occupancy using the active locale and exact fallback", () => {
  const ja = createCoreMessageLookup("ja", {ja: {"palette.channel.voice.count": "{count} 人"}});
  expect(formatCoreMessage(ja, "palette.channel.voice.count", {count: 2})).toBe("2 人");
  expect(formatCoreMessage(createCoreMessageLookup("ja", {ja: {"palette.channel.voice.count": "{invalid}"}}), "palette.channel.voice.count", {count: 2})).toBe("In the room now: 2");
  expect(formatCoreMessage(createCoreMessageLookup("ru", {ru: LEGACY_RUSSIAN}), "palette.channel.voice.count", {count: 2})).toBe("В комнате сейчас: 2");
});


it("formats thread title counts with strict placeholders and English fallback", () => {
  const ja = createCoreMessageLookup("ja", {ja: {"dialogs.thread.title": "スレッド ({count})"}});
  expect(formatCoreMessage(ja, "dialogs.thread.title", {count: 1})).toBe("スレッド (1)");
  expect(formatCoreMessage(createCoreMessageLookup("ja", {ja: {"dialogs.thread.title": "{wrong}"}}), "dialogs.thread.title", {count: 0})).toBe("Thread (0)");
});


it("formats voice room counts and user-owned names without recursively substituting placeholders", () => {
  const ja = createCoreMessageLookup("ja", {ja: {"dialogs.voiceRoom.title": "{count} · {name}", "dialogs.voiceRoom.description": "{invalid}"}});
  expect(formatCoreMessage(ja, "dialogs.voiceRoom.title", {name: "Room {count}", count: 2})).toBe("2 · Room {count}");
  expect(formatCoreMessage(ja, "dialogs.voiceRoom.description", {max: 10})).toBe("Voice channel participants (max. 10).");
});


it("formats create channel capacity with validated placeholders", () => {
  const ja = createCoreMessageLookup("ja", {ja: {"dialogs.createChannel.capacity": "参加人数 ({min}–{max})"}});
  expect(formatCoreMessage(ja, "dialogs.createChannel.capacity", {min: 2, max: 10})).toBe("参加人数 (2–10)");
  expect(formatCoreMessage(createCoreMessageLookup("ja", {ja: {"dialogs.createChannel.capacity": "{max}"}}), "dialogs.createChannel.capacity", {min: 2, max: 10})).toBe("Maximum participants (2–10)");
});


it("preserves byte thresholds and precision with localized unit templates", () => {
  const en = createCoreMessageLookup("en");
  const ru = createCoreMessageLookup("ru", {ru: LEGACY_RUSSIAN});
  const ja = createCoreMessageLookup("ja", {ja: {"units.bytes.kib": "{value} キビバイト", "units.bytes.mib": "{wrong}"}});
  for (const [bytes, expected] of [[undefined, "0 B"], [0, "0 B"], [-1, "0 B"], [1023, "1023 B"], [1024, "1.0 KiB"], [1536, "1.5 KiB"], [1048576, "1.00 MiB"], [1073741824, "1.00 GiB"]] as const) {
    expect(formatCoreBytes(en, bytes)).toBe(expected);
  }
  expect(formatCoreBytes(ru, 1024)).toBe("1.0 КБ");
  expect(formatCoreBytes(ja, 1536)).toBe("1.5 キビバイト");
  expect(formatCoreBytes(ja, 1048576)).toBe("1.00 MiB");
});


it("localizes every slash description while preserving the original registry and unknown fallback", () => {
  const en = createCoreMessageLookup("en");
  const ru = createCoreMessageLookup("ru", {ru: LEGACY_RUSSIAN});
  const ja = createCoreMessageLookup("ja", {ja: {"workspace.slash.poll": "投票"}});
  for (const command of SLASH_COMMANDS) {
    expect(describeCoreSlashCommand(ru, command)).toBe(command.desc);
    expect(describeCoreSlashCommand(en, command)).not.toBe(command.desc);
    expect(describeCoreSlashCommand(en, command)).toBe(CORE_ENGLISH[`workspace.slash.${command.cmd.slice(1)}` as CoreMessageKey]);
  }
  expect(describeCoreSlashCommand(ja, {cmd: "/poll", desc: "legacy"})).toBe("投票");
  expect(describeCoreSlashCommand(ja, {cmd: "/task", desc: "legacy"})).toContain("/task Title [high|medium|low]");
  expect(describeCoreSlashCommand(en, {cmd: "/unknown", desc: "Literal {name}"})).toBe("Literal {name}");
  expect(describeCoreSlashCommand(en, {cmd: "xpoll", desc: "Literal"})).toBe("Literal");
});

it("formats call-surface scope, stream and ms templates with strict placeholders and literal peer names", () => {
  const ja = createCoreMessageLookup("ja", {ja: {
    "call.scope.sfu": "{count} 人参加 · Go-SFU",
    "call.scope.p2p": "{peer} と直接 P2P",
    "call.units.ms": "{value} ミリ秒",
    "call.stream.number": "{invalid}",
  }});
  expect(formatCoreMessage(ja, "call.scope.sfu", {count: 3})).toBe("3 人参加 · Go-SFU");
  expect(formatCoreMessage(ja, "call.scope.p2p", {peer: "Alice {count}"})).toBe("Alice {count} と直接 P2P");
  expect(formatCoreMessage(ja, "call.units.ms", {value: 24})).toBe("24 ミリ秒");
  expect(formatCoreMessage(ja, "call.stream.number", {number: 2})).toBe("Stream 2");
  expect(formatCoreMessage(createCoreMessageLookup("ru", {ru: LEGACY_RUSSIAN}), "call.scope.sfu", {count: 2})).toBe("Go-SFU · 2 уч.");
  expect(formatCoreMessage(createCoreMessageLookup("ja", {ja: {"call.diag.e2eeDecryptFailures": "E2EE復号エラー ({count})"}}), "call.diag.e2eeDecryptFailures", {count: 4})).toBe("E2EE復号エラー (4)");
  expect(formatCoreMessage(createCoreMessageLookup("ja", {ja: {"call.footer.packetLoss": "{invalid}"}}), "call.footer.packetLoss", {percent: 3})).toBe("loss 3%");
  expect(formatCoreMessage(createCoreMessageLookup("ja", {ja: {"call.units.kbps": "{value} キロbps", "call.popover.speakerNumber": "{number} 番スピーカー"}}), "call.units.kbps", {value: "128"})).toBe("128 キロbps");
  expect(formatCoreMessage(createCoreMessageLookup("ja", {ja: {"call.popover.speakerNumber": "{number} 番スピーカー"}}), "call.popover.speakerNumber", {number: 2})).toBe("2 番スピーカー");
  expect(formatCoreMessage(createCoreMessageLookup("ja", {ja: {"call.transfer.sending": "{percent}% 送信中: {name}"}}), "call.transfer.sending", {name: "doc-{percent}.pdf", percent: 45})).toBe("45% 送信中: doc-{percent}.pdf");
  expect(formatCoreMessage(createCoreMessageLookup("ja", {ja: {"call.transfer.receiving": "{invalid}"}}), "call.transfer.receiving", {name: "a.bin", percent: 80})).toBe("Receiving a.bin: 80%");
});

it("keeps server/internal/localization/core_reference_en.json in exact parity with CORE_ENGLISH", () => {
  const refPath = path.resolve(__dirname, "../../../../server/internal/localization/core_reference_en.json");
  const parsed = JSON.parse(fs.readFileSync(refPath, "utf8")) as {
    core_schema_version: number;
    messages: Record<string, string>;
  };
  expect(parsed.core_schema_version).toBe(1);
  expect(parsed.messages).toEqual(CORE_ENGLISH);
});
