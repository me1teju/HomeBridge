// Part of this app's update "fingerprint": an EAS Update only reaches builds
// with the same one. Builds that talked to Supabase must never receive code
// written for the HomeBridge server, so the server is named here.
module.exports = {
  extraSources: [{ type: 'contents', id: 'server', contents: 'homebridge-api-v1', reasons: ['server'] }],
};
