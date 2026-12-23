"use strict";
const { MongoMemoryReplSet } = require("mongodb-memory-server");
const fs = require("fs");
const path = require("path");

// Pin the MongoDB binary version for deterministic downloads across CI/dev.
// Prevents transient download failures from fastdl outages.
// Override via env if you need a specific version.
process.env.MONGOMS_VERSION = process.env.MONGOMS_VERSION || "7.0.14";

// Only pin the distro on Ubuntu; MMS auto-detects other platforms.
try {
  const osRelease = fs.readFileSync("/etc/os-release", "utf8");
  if (/^ID=ubuntu/m.test(osRelease)) {
    process.env.MONGOMS_DISTRO = process.env.MONGOMS_DISTRO || "ubuntu-22.04";
  }
} catch (_) {
  // Not Linux or unreadable — let MMS auto-detect.
}

module.exports = async function globalSetup() {
  // Single-node replica set so multi-document transactions (withTransaction)
  // actually run in tests. A standalone mongod would reject transactions.
  const replset = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  global.__MONGOD__ = replset;
  fs.writeFileSync(path.join(__dirname, ".mongo-uri"), replset.getUri(), "utf8");
};
