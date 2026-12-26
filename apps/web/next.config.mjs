import path from "node:path";

export default {
  serverExternalPackages: ["bullmq", "ioredis"],
  webpack(config) {
    // Resolve the fork's Studio source against the web app's React and CodeMirror.
    config.resolve.modules.unshift(path.resolve("node_modules"));
    return config;
  },
};
