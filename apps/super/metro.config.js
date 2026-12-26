// Metro (the bundler): also watch the shared server client, which lives outside this app
// (packages/api-client, installed as @homebridge/api-client).
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
config.watchFolders = [...(config.watchFolders ?? []), path.resolve(__dirname, '../../packages/api-client')];

module.exports = config;
