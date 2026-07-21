(() => {
  "use strict";

  const databaseName = "BurnToolDB";
  const settingsStoreName = "settings";
  const minimumStartBlock = 93466383;
  const fieldId = "burntool-start-block-setting";

  const delay = (milliseconds) =>
    new Promise((resolve) => window.setTimeout(resolve, milliseconds));

  async function waitForDatabase() {
    if (typeof indexedDB.databases !== "function") {
      await delay(1000);
      return true;
    }

    for (let attempt = 0; attempt < 25; attempt += 1) {
      const databases = await indexedDB.databases();
      if (databases.some((database) => database.name === databaseName)) {
        return true;
      }
      await delay(200);
    }

    return false;
  }

  async function openDatabase() {
    if (!(await waitForDatabase())) {
      throw new Error("设置数据库尚未初始化，请刷新页面后重试");
    }

    return new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName);

      request.onupgradeneeded = () => {
        request.transaction.abort();
        reject(new Error("设置数据库尚未初始化，请刷新页面后重试"));
      };
      request.onerror = () => reject(request.error || new Error("无法打开设置数据库"));
      request.onsuccess = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(settingsStoreName)) {
          database.close();
          reject(new Error("未找到设置数据表"));
          return;
        }
        resolve(database);
      };
    });
  }

  function readRecord(store, key) {
    return new Promise((resolve, reject) => {
      const request = store.get(key);
      request.onerror = () => reject(request.error || new Error("读取设置失败"));
      request.onsuccess = () => resolve(request.result);
    });
  }

  function isValidBlock(value) {
    return Number.isSafeInteger(value) && value >= minimumStartBlock;
  }

  async function readStartBlock() {
    const database = await openDatabase();

    try {
      const transaction = database.transaction(settingsStoreName, "readonly");
      const store = transaction.objectStore(settingsStoreName);
      const [startRecord, progressRecord] = await Promise.all([
        readRecord(store, "startBlock"),
        readRecord(store, "lastSyncBlock"),
      ]);
      const savedStart = Number(startRecord?.value);
      const currentProgress = Number(progressRecord?.value);

      if (isValidBlock(savedStart)) {
        return savedStart;
      }
      if (isValidBlock(currentProgress)) {
        return currentProgress;
      }
      return minimumStartBlock;
    } finally {
      database.close();
    }
  }

  async function applyStartBlock(startBlock) {
    const database = await openDatabase();

    return new Promise((resolve, reject) => {
      const transaction = database.transaction(settingsStoreName, "readwrite");
      const store = transaction.objectStore(settingsStoreName);
      let previousProgress = 0;
      let nextProgress = startBlock;

      transaction.oncomplete = () => {
        database.close();
        resolve({ previousProgress, nextProgress });
      };
      transaction.onerror = () => {
        database.close();
        reject(transaction.error || new Error("保存起始区块失败"));
      };
      transaction.onabort = () => {
        database.close();
        reject(transaction.error || new Error("保存起始区块失败"));
      };

      const progressRequest = store.get("lastSyncBlock");
      progressRequest.onerror = () => transaction.abort();
      progressRequest.onsuccess = () => {
        const storedProgress = Number(progressRequest.result?.value);
        previousProgress = Number.isSafeInteger(storedProgress) ? storedProgress : 0;
        nextProgress = Math.max(previousProgress, startBlock);
        store.put({ key: "startBlock", value: startBlock });
        store.put({ key: "lastSyncBlock", value: nextProgress });
      };
    });
  }

  function createStartBlockField(form) {
    if (form.querySelector(`#${fieldId}`)) {
      return;
    }

    const divider = form.querySelector(".ant-divider");
    if (!divider) {
      return;
    }

    const field = document.createElement("div");
    field.id = fieldId;
    field.className = "ant-form-item";
    field.style.marginBottom = "24px";

    const label = document.createElement("label");
    label.htmlFor = `${fieldId}-input`;
    label.textContent = "同步起始区块";
    label.style.display = "block";
    label.style.marginBottom = "8px";

    const controls = document.createElement("div");
    controls.style.display = "flex";
    controls.style.gap = "8px";

    const input = document.createElement("input");
    input.id = `${fieldId}-input`;
    input.className = "ant-input";
    input.type = "number";
    input.min = String(minimumStartBlock);
    input.step = "1";
    input.placeholder = `不早于 ${minimumStartBlock}`;
    input.style.flex = "1";

    const button = document.createElement("button");
    button.type = "button";
    button.className = "ant-btn ant-btn-default";
    button.textContent = "应用起始区块";

    const help = document.createElement("div");
    help.textContent = `最低为合约部署区块 ${minimumStartBlock}；只会向前推进，不会回退。`;
    help.style.color = "rgba(0, 0, 0, 0.45)";
    help.style.fontSize = "12px";
    help.style.marginTop = "6px";

    const status = document.createElement("div");
    status.setAttribute("role", "status");
    status.style.fontSize = "12px";
    status.style.marginTop = "6px";

    controls.append(input, button);
    field.append(label, controls, help, status);
    divider.before(field);

    input.disabled = true;
    button.disabled = true;
    status.textContent = "正在读取当前设置…";

    readStartBlock()
      .then((startBlock) => {
        input.value = String(startBlock);
        status.textContent = "";
      })
      .catch((error) => {
        input.value = String(minimumStartBlock);
        status.textContent = error.message || "读取设置失败";
        status.style.color = "#ff4d4f";
      })
      .finally(() => {
        input.disabled = false;
        button.disabled = false;
      });

    button.addEventListener("click", async () => {
      const startBlock = Number(input.value);
      status.style.color = "";

      if (!isValidBlock(startBlock)) {
        status.textContent = `请输入不小于 ${minimumStartBlock} 的整数区块高度`;
        status.style.color = "#ff4d4f";
        return;
      }

      input.disabled = true;
      button.disabled = true;
      button.textContent = "正在应用…";

      try {
        const { previousProgress, nextProgress } = await applyStartBlock(startBlock);
        status.style.color = "#52c41a";
        status.textContent =
          nextProgress > previousProgress
            ? `同步进度已调整到 ${nextProgress}，正在刷新页面…`
            : `起始区块已保存；当前进度 ${previousProgress} 更高，不会回退。正在刷新…`;
        window.setTimeout(() => window.location.reload(), 800);
      } catch (error) {
        status.textContent = error.message || "保存起始区块失败";
        status.style.color = "#ff4d4f";
        input.disabled = false;
        button.disabled = false;
        button.textContent = "应用起始区块";
      }
    });
  }

  function findSettingsForm() {
    for (const form of document.querySelectorAll(".ant-form")) {
      const text = form.textContent || "";
      if (text.includes("RPC 节点") && text.includes("发奖私钥")) {
        createStartBlockField(form);
      }
    }
  }

  const observer = new MutationObserver(findSettingsForm);
  observer.observe(document.documentElement, { childList: true, subtree: true });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", findSettingsForm, { once: true });
  } else {
    findSettingsForm();
  }
})();
