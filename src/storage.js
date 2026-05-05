const fs = require("fs");
const path = require("path");

class JsonStore {
  constructor(filePath, initialValue) {
    this.filePath = filePath;
    this.initialValue = initialValue;
    this.data = this.load();
  }

  ensureDir() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
  }

  load() {
    this.ensureDir();
    if (!fs.existsSync(this.filePath)) {
      fs.writeFileSync(this.filePath, JSON.stringify(this.initialValue, null, 2));
      return structuredClone(this.initialValue);
    }

    try {
      return JSON.parse(fs.readFileSync(this.filePath, "utf8"));
    } catch (error) {
      fs.writeFileSync(this.filePath, JSON.stringify(this.initialValue, null, 2));
      return structuredClone(this.initialValue);
    }
  }

  save() {
    this.ensureDir();
    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2));
  }
}

module.exports = { JsonStore };
