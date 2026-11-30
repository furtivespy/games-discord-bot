const baseUrl = "https://www.googleapis.com/customsearch/v1/?";

class GoogleSearch {
  constructor(options = {}) {
    const config = options || {};
    this.cx = typeof config.cx === "string" ? config.cx.trim() : "";
    this.key = typeof config.key === "string" ? config.key.trim() : "";
    this.logger = config.logger || null;
  }

  warn(message) {
    if (typeof this.logger?.warn === "function") {
      this.logger.warn(message);
    } else if (typeof this.logger?.log === "function") {
      this.logger.log(message, "warn");
    } else {
      console.warn(message);
    }
  }

  async getGoogleImgs(searchTerm, isGif, start = 1, safeSearch = true) {
    if (!this.key || !this.cx) {
      this.warn(
        "GoogleSearch skipped: Google Custom Search API key or search engine ID is not configured."
      );
      return [];
    }

    const query = new URLSearchParams();
    query.set("q", searchTerm);
    query.set("safe", safeSearch ? "high" : "off");
    query.set("cx", this.cx);
    query.set("key", this.key);
    query.set("searchType", "image");
    query.set("start", start);
    if (isGif) query.set("fileType", "gif");
    else query.set("fileType", "jpg,png,webp,gif");

    const url = baseUrl + query.toString();
    const res = await fetch(url);
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const apiMessage = json?.error?.message || `HTTP ${res.status}`;
      this.warn(`GoogleSearch request failed: ${apiMessage}`);
      return [];
    }
    return Array.isArray(json?.items) ? json.items : [];
  }

  async getRandomGoogleImg(searchTerm, isGif, safeSearch = true) {
    const results = await this.getGoogleImgs(
      searchTerm,
      isGif,
      Math.floor(Math.random() * 25) + 1,
      safeSearch
    );
    if (!Array.isArray(results) || results.length === 0) {
      return null;
    }
    return results[Math.floor(Math.random() * results.length)];
  }
}

module.exports = GoogleSearch;