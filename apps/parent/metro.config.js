const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const config = getDefaultConfig(__dirname);

// The server client is shared with the other apps and lives outside this folder.
config.watchFolders = [...(config.watchFolders ?? []), path.resolve(__dirname, '../../packages/api-client')];

module.exports = config;
