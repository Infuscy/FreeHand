// Portable mode: a folder named "data" beside the app's executable keeps what the app and its bundled CLI write, so
// an unzipped app can be carried to another computer and leaves no settings or conversations in the user's profile.
const fs = require("node:fs");
const path = require("node:path");

// The folders standing in for FREEHAND_HOME (normally ~/.freehand) and Electron's user data, or null when there is
// no data folder.
function portableData(execPath) {
  const data = path.join(path.dirname(execPath), "data");
  try {
    if (!fs.statSync(data).isDirectory()) return null;
  } catch {
    return null;
  }
  return { data, home: path.join(data, "freehand"), userData: path.join(data, "desktop") };
}

module.exports = { portableData };
