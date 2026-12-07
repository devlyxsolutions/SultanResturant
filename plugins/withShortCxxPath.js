const { withSettingsGradle, createRunOncePlugin } = require('@expo/config-plugins');

/**
 * On Windows, deep paths inside node_modules (e.g. react-native-worklets, rnreanimated codegen)
 * exceed Ninja's 260-char MAX_PATH limit when CMake places .cxx intermediates inside the workspace.
 * 1) Move buildStagingDirectory to C:/cx/<module> so the base .cxx prefix is short.
 * 2) Pass -DCMAKE_OBJECT_PATH_MAX=100 so CMake MD5-hashes deep object subdirectories (like
 *    rnreanimated_autolinked_build/.../ComponentDescriptors.cpp.o) well below 260 chars.
 */
function withShortCxxPath(config) {
  return withSettingsGradle(config, (cfg) => {
    if (cfg.modResults.language !== 'groovy') return cfg;
    const marker = '// [withShortCxxPath]';
    if (cfg.modResults.contents.includes(marker)) return cfg;

    const snippet = `
${marker}
if (System.getProperty('os.name').toLowerCase().contains('windows')) {
  gradle.beforeProject { proj ->
    def applyShortCxx = {
      def androidExt = proj.extensions.findByName('android')
      if (androidExt != null && androidExt.hasProperty('externalNativeBuild')) {
        androidExt.externalNativeBuild.cmake.buildStagingDirectory = new File('C:/cx', proj.name)
        androidExt.defaultConfig.externalNativeBuild.cmake.arguments('-DCMAKE_OBJECT_PATH_MAX=100')
      }
    }
    proj.plugins.withId('com.android.library') { applyShortCxx() }
    proj.plugins.withId('com.android.application') { applyShortCxx() }
  }
}
`;
    cfg.modResults.contents = `${cfg.modResults.contents.trimEnd()}\n${snippet}`;
    return cfg;
  });
}

module.exports = createRunOncePlugin(withShortCxxPath, 'with-short-cxx-path', '1.0.0');
