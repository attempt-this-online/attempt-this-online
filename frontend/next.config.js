const nextBuildId = require('next-build-id');

module.exports = {
  output: 'export',
  basePath: process.env.NEXT_PUBLIC_BASE_PATH || '',
  trailingSlash: true,
  generateBuildId: () => nextBuildId({ dir: __dirname, describe: true }),
  webpack: (config, {
    buildId, webpack,
  }) => {
    config.plugins.push(new webpack.DefinePlugin({ buildId: JSON.stringify(buildId) }));
    return config;
  },
};
