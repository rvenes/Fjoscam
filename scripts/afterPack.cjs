const { verifyArchive } = require('./compileElectron.cjs');
const packageVendor = require('./packageVendor.cjs');

module.exports = async context => {
  verifyArchive(context.packager.projectDir, context.packager.getResourcesDir(context.appOutDir));
  await packageVendor(context);
};
