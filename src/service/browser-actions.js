const MAX_SNAPSHOT_TEXT_CHARS = 16_000;
const MAX_SNAPSHOT_ELEMENTS = 150;
const MAX_SELECT_OPTIONS = 32;
const MAX_SELECT_OPTION_TEXT = 80;

const INSPECT_STYLE_PROPS = [
  'display',
  'position',
  'visibility',
  'opacity',
  'color',
  'backgroundColor',
  'fontSize',
  'fontFamily',
  'fontWeight',
  'lineHeight',
  'margin',
  'padding',
  'border',
  'borderRadius',
  'width',
  'height',
  'zIndex',
  'overflow',
  'flexDirection',
  'alignItems',
  'justifyContent',
  'gridTemplateColumns',
];

function ok(data) {
  return { ok: true, data };
}

function fail(error) {
  return { ok: false, error: String(error).slice(0, 1800) };
}

function formatError(err, fallback) {
  if (err instanceof Error && err.message) {
    return err.message.split('\n')[0];
  }
  return fallback;
}

function parseDialogPolicy(dialogParam) {
  if (!dialogParam) {
    return null;
  }
  if (dialogParam === 'accept') {
    return { accept: true, promptText: undefined };
  }
  if (dialogParam === 'dismiss') {
    return { accept: false, promptText: undefined };
  }
  if (typeof dialogParam === 'object') {
    return {
      accept: dialogParam.accept !== false,
      promptText: typeof dialogParam.promptText === 'string' ? dialogParam.promptText : undefined,
    };
  }
  return null;
}

async function withAgentDialogPolicy(tab, dialogParam, fn) {
  const policy = parseDialogPolicy(dialogParam);
  if (!policy) {
    return fn();
  }
  tab.pendingAgentDialog = policy;
  try {
    return await fn();
  } finally {
    if (tab.pendingAgentDialog === policy) {
      tab.pendingAgentDialog = null;
    }
  }
}

export async function handleBrowserAction(browserManager, surfaceManager, request) {
  const { action, parameters = {}, context = { directory: null, sessionId: null } } = request;

  try {
    switch (action) {
      case 'browser.open':
        return await handleOpen(browserManager, surfaceManager, parameters, context);
      case 'browser.snapshot':
        return await handleSnapshot(browserManager, parameters);
      case 'browser.click':
        return await handleClick(browserManager, surfaceManager, parameters);
      case 'browser.type':
        return await handleType(browserManager, surfaceManager, parameters);
      case 'browser.select':
        return await handleSelect(browserManager, surfaceManager, parameters);
      case 'browser.scroll':
        return await handleScroll(browserManager, surfaceManager, parameters);
      case 'browser.back':
        return await handleHistory(browserManager, surfaceManager, parameters, 'back');
      case 'browser.forward':
        return await handleHistory(browserManager, surfaceManager, parameters, 'forward');
      case 'browser.inspect':
        return await handleInspect(browserManager, parameters);
      case 'browser.capture':
        return await handleCapture(browserManager, parameters);
      case 'browser.resize':
        return await handleResize(browserManager, surfaceManager, parameters);
      case 'browser.close':
        return await handleClose(browserManager, parameters, context);
      default:
        return fail(`Unsupported browser action "${action}".`);
    }
  } catch (err) {
    return fail(formatError(err, `Browser action "${action}" failed.`));
  }
}

async function handleOpen(browserManager, surfaceManager, parameters, context) {
  let parsedUrl;
  try {
    parsedUrl = new URL(parameters.url);
  } catch {
    return fail(`Invalid URL "${parameters.url}". Provide an absolute http:// or https:// URL.`);
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return fail(`Unsupported URL scheme "${parsedUrl.protocol}". Only http:// and https:// URLs are allowed.`);
  }

  let tab;
  let openedNewTab = false;
  if (parameters.tabId !== undefined) {
    const resolved = await browserManager.resolveTabForAction(parameters.tabId);
    if (resolved.error) {
      return fail(resolved.error);
    }
    tab = resolved.tab;
  } else {
    tab = await browserManager.createTab({
      background: true,
      createdByAgent: true,
      ownerSessionId: context?.sessionId ?? null,
    });
    openedNewTab = true;
  }

  try {
    return await withAgentDialogPolicy(tab, parameters.dialog, async () => {
      if (parameters.viewport) {
        await browserManager.setTabViewport(tab, parameters.viewport);
      }

      await tab.page.goto(parsedUrl.toString(), {
        waitUntil: 'domcontentloaded',
        timeout: 30_000,
      });

      let settled = true;
      try {
        await tab.page.waitForLoadState('networkidle', { timeout: 3_000 });
      } catch {
        settled = false;
      }

      const title = await tab.page.title().catch(() => '');
      const url = tab.page.url() || parsedUrl.toString();

      if (tab.id === browserManager.activeTabId) {
        surfaceManager.notifyContentChanged();
      }

      const data = {
        url,
        title,
        opened: true,
        settled,
        viewport: { ...tab.viewport },
      };
      if (openedNewTab) {
        data.tabId = tab.id;
      }
      return ok(data);
    });
  } catch (err) {
    if (openedNewTab) {
      // Auto-close failed new tabs so failed navigations do not leave empty about:blank tabs behind.
      await browserManager.closeTab(tab.id).catch(() => undefined);
    }
    return fail(`Failed to open ${parsedUrl.toString()}: ${formatError(err, 'navigation failed')}`);
  }
}

async function handleSnapshot(browserManager, parameters) {
  const resolved = await browserManager.resolveTabForAction(parameters.tabId);
  if (resolved.error) {
    return fail(resolved.error);
  }
  const { tab } = resolved;

  try {
    const snap = await tab.page.evaluate(
      ({ scopeSelector, maxTextChars, maxElements, maxOptions, maxOptionText }) => {
        const root = scopeSelector ? document.querySelector(scopeSelector) : document.body;
        if (scopeSelector && !root) {
          return { missingScope: true };
        }
        const targetRoot = root || document.documentElement;

        const cssEscape = (str) => {
          if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
            return CSS.escape(str);
          }
          return String(str).replace(/([^\w-])/g, '\\$1');
        };

        const isUnique = (selector) => {
          try {
            return document.querySelectorAll(selector).length === 1;
          } catch {
            return false;
          }
        };

        const buildSelector = (el) => {
          if (el.id) {
            const sel = `#${cssEscape(el.id)}`;
            if (isUnique(sel)) return sel;
          }
          const testId = el.getAttribute('data-testid');
          if (testId) {
            const sel = `[data-testid="${cssEscape(testId)}"]`;
            if (isUnique(sel)) return sel;
          }
          const name = el.getAttribute('name');
          if (name) {
            const sel = `${el.tagName.toLowerCase()}[name="${cssEscape(name)}"]`;
            if (isUnique(sel)) return sel;
          }
          const parts = [];
          let current = el;
          while (current && current.nodeType === 1 && current !== document.body && current !== document.documentElement) {
            const tag = current.tagName.toLowerCase();
            if (current.id) {
              const idSel = `#${cssEscape(current.id)}`;
              if (isUnique(idSel)) {
                parts.unshift(idSel);
                break;
              }
            }
            const parent = current.parentElement;
            if (!parent) {
              parts.unshift(tag);
              break;
            }
            const sameTagSiblings = Array.from(parent.children).filter((c) => c.tagName === current.tagName);
            if (sameTagSiblings.length === 1) {
              parts.unshift(tag);
            } else {
              const idx = sameTagSiblings.indexOf(current) + 1;
              parts.unshift(`${tag}:nth-of-type(${idx})`);
            }
            const candidate = parts.join(' > ');
            if (isUnique(candidate)) {
              return candidate;
            }
            current = parent;
          }
          return parts.join(' > ') || el.tagName.toLowerCase();
        };

        const SENSITIVE_AUTOCOMPLETE = new Set([
          'current-password',
          'new-password',
          'one-time-code',
          'cc-number',
          'cc-csc',
        ]);

        const isSensitiveInput = (el) => {
          if (!el || el.nodeType !== 1) return false;
          if (el.tagName === 'INPUT') {
            const type = (el.getAttribute('type') || 'text').toLowerCase();
            if (type === 'password') return true;
          }
          if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            const ac = (el.getAttribute('autocomplete') || '').toLowerCase().trim();
            if (ac) {
              for (const token of ac.split(/\s+/)) {
                if (SENSITIVE_AUTOCOMPLETE.has(token)) return true;
              }
            }
          }
          return false;
        };

        const getAccessibleLabel = (el) => {
          const ariaLabel = el.getAttribute('aria-label')?.trim();
          if (ariaLabel) return ariaLabel;
          const labelledBy = el.getAttribute('aria-labelledby');
          if (labelledBy) {
            const labelText = labelledBy
              .split(/\s+/)
              .map((id) => document.getElementById(id)?.textContent?.trim() || '')
              .filter(Boolean)
              .join(' ');
            if (labelText) return labelText;
          }
          if (el.id) {
            const labelEl = document.querySelector(`label[for="${cssEscape(el.id)}"]`);
            const labelText = labelEl?.textContent?.trim();
            if (labelText) return labelText;
          }
          const wrappingLabel = el.closest('label');
          if (wrappingLabel) {
            const clone = wrappingLabel.cloneNode(true);
            clone.querySelectorAll('input, select, textarea').forEach((n) => n.remove());
            const labelText = clone.textContent?.trim();
            if (labelText) return labelText;
          }
          const placeholder = el.getAttribute('placeholder')?.trim();
          if (placeholder) return placeholder;
          const title = el.getAttribute('title')?.trim();
          if (title) return title;
          const alt = el.getAttribute('alt')?.trim();
          if (alt) return alt;
          if (el.tagName === 'INPUT' && !isSensitiveInput(el)) {
            const type = (el.getAttribute('type') || 'text').toLowerCase();
            if (type === 'button' || type === 'submit' || type === 'reset') {
              const val = el.value?.trim();
              if (val) return val;
            }
          }
          if (isSensitiveInput(el)) {
            return '';
          }
          const inner = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
          return inner.slice(0, 120);
        };

        const isVisible = (el) => {
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
            return false;
          }
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        };

        const rawText = (targetRoot.innerText || targetRoot.textContent || '').replace(/\r\n/g, '\n').trim();
        const textTotalChars = rawText.length;
        const textTruncated = textTotalChars > maxTextChars;
        const text = textTruncated ? rawText.slice(0, maxTextChars) : rawText;

        const interactiveSelector = [
          'a[href]',
          'button',
          'input:not([type="hidden"])',
          'select',
          'textarea',
          '[role="button"]',
          '[role="link"]',
          '[role="checkbox"]',
          '[role="radio"]',
          '[role="tab"]',
          '[role="menuitem"]',
          '[role="combobox"]',
          '[role="switch"]',
          '[tabindex]:not([tabindex="-1"])',
        ].join(', ');

        const candidates = Array.from(targetRoot.querySelectorAll(interactiveSelector)).filter(isVisible);
        const interactiveElementsOnPage = candidates.length;
        const elementsTruncated = interactiveElementsOnPage > maxElements;
        const slice = candidates.slice(0, maxElements);

        const vw = window.innerWidth;
        const vh = window.innerHeight;

        const elements = slice.map((el) => {
          const rect = el.getBoundingClientRect();
          const inViewport = rect.bottom > 0 && rect.right > 0 && rect.top < vh && rect.left < vw;
          const tag = el.tagName.toLowerCase();
          const item = {
            selector: buildSelector(el),
            tag,
            bounds: {
              x: Math.round(rect.x),
              y: Math.round(rect.y),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            },
          };

          if (inViewport) item.inViewport = true;
          if (tag === 'input' || tag === 'button') {
            const typeAttr = el.getAttribute('type');
            if (typeAttr) item.type = typeAttr.toLowerCase();
          }
          const role = el.getAttribute('role');
          if (role) item.role = role;

          const label = getAccessibleLabel(el);
          if (label) {
            item.label = label;
          } else {
            item.missingAccessibleName = true;
          }

          if (el.disabled || el.getAttribute('aria-disabled') === 'true') {
            item.disabled = true;
          }

          if (tag === 'select') {
            item.multiple = Boolean(el.multiple);
            const allOptions = Array.from(el.options);
            let optionsTruncated = allOptions.length > maxOptions;
            const capped = allOptions.slice(0, maxOptions).map((opt) => {
              const rawOptLabel = (opt.label || opt.text || '').trim();
              const rawOptValue = opt.value ?? '';
              let optLabel = rawOptLabel;
              let optValue = rawOptValue;
              if (optLabel.length > maxOptionText) {
                optLabel = optLabel.slice(0, maxOptionText);
                optionsTruncated = true;
              }
              if (optValue.length > maxOptionText) {
                optValue = optValue.slice(0, maxOptionText);
                optionsTruncated = true;
              }
              return {
                label: optLabel,
                value: optValue,
                selected: Boolean(opt.selected),
                disabled: Boolean(opt.disabled),
              };
            });
            item.options = capped;
            if (optionsTruncated) {
              item.optionsTruncated = true;
            }
          }

          return item;
        });

        const scrollY = Math.round(window.scrollY || document.documentElement.scrollTop || 0);
        const scrollHeight = Math.max(
          document.body?.scrollHeight || 0,
          document.documentElement?.scrollHeight || 0,
        );
        const maxScrollY = Math.max(0, Math.round(scrollHeight - window.innerHeight));

        return {
          missingScope: false,
          scrollY,
          maxScrollY,
          text,
          textTruncated,
          textTotalChars,
          elements,
          elementsTruncated,
          interactiveElementsOnPage,
        };
      },
      {
        scopeSelector: parameters.selector || null,
        maxTextChars: MAX_SNAPSHOT_TEXT_CHARS,
        maxElements: MAX_SNAPSHOT_ELEMENTS,
        maxOptions: MAX_SELECT_OPTIONS,
        maxOptionText: MAX_SELECT_OPTION_TEXT,
      },
    );

    if (snap.missingScope) {
      return fail(`No element matches scope selector "${parameters.selector}".`);
    }

    const tabs = await browserManager.listTabs();
    const data = {
      url: tab.page.url() || 'about:blank',
      title: await tab.page.title().catch(() => ''),
      scope: parameters.selector || 'body',
      scrollY: snap.scrollY,
      maxScrollY: snap.maxScrollY,
      text: snap.text,
      elements: snap.elements,
      viewport: { ...tab.viewport },
      tabs,
    };

    if (snap.textTruncated) {
      data.textTruncated = true;
      data.textTotalChars = snap.textTotalChars;
    }
    if (snap.elementsTruncated) {
      data.elementsTruncated = true;
      data.interactiveElementsOnPage = snap.interactiveElementsOnPage;
    }
    if (tab.consoleProblems.length > 0) {
      data.consoleProblems = tab.consoleProblems.slice(-20);
    }

    return ok(data);
  } catch (err) {
    return fail(`Failed to snapshot page: ${formatError(err, 'evaluation failed')}`);
  }
}

async function handleClick(browserManager, surfaceManager, parameters) {
  const resolved = await browserManager.resolveTabForAction(parameters.tabId);
  if (resolved.error) {
    return fail(resolved.error);
  }
  const { tab } = resolved;

  if (!parameters.selector && !parameters.text) {
    return fail('Provide either "selector" or "text" to click.');
  }

  try {
    let targetSelector = parameters.selector;
    let label = '';

    if (parameters.selector) {
      const locator = tab.page.locator(parameters.selector).first();
      const count = await tab.page.locator(parameters.selector).count();
      if (count === 0) {
        return fail(`No element matches "${parameters.selector}". Run browser.snapshot to inspect available selectors.`);
      }
      label = await locator.evaluate((el) => {
        const sensitiveAc = new Set(['current-password', 'new-password', 'one-time-code', 'cc-number', 'cc-csc']);
        const isSensitive =
          (el.tagName === 'INPUT' && (el.getAttribute('type') || 'text').toLowerCase() === 'password') ||
          ((el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') &&
            (el.getAttribute('autocomplete') || '')
              .toLowerCase()
              .split(/\s+/)
              .some((tok) => sensitiveAc.has(tok)));
        const safeValue = isSensitive ? '' : el.value || '';
        return (
          el.getAttribute('aria-label') ||
          el.innerText ||
          el.textContent ||
          safeValue ||
          el.getAttribute('title') ||
          ''
        )
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120);
      }).catch(() => '');
      await withAgentDialogPolicy(tab, parameters.dialog, () => locator.click({ timeout: 10_000 }));
    } else {
      const wanted = parameters.text.trim();
      const found = await tab.page.evaluate((targetText) => {
        const cssEscape = (str) =>
          typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(str)
            : String(str).replace(/([^\w-])/g, '\\$1');

        const isVisible = (el) => {
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
            return false;
          }
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        };

        const interactive = Array.from(
          document.querySelectorAll(
            'a[href], button, input[type="button"], input[type="submit"], input[type="reset"], [role="button"], [role="link"], [role="tab"], [role="menuitem"], label',
          ),
        ).filter(isVisible);

        const labelOf = (el) =>
          (
            el.getAttribute('aria-label') ||
            el.innerText ||
            el.textContent ||
            el.value ||
            el.getAttribute('title') ||
            ''
          )
            .replace(/\s+/g, ' ')
            .trim();

        let matches = interactive.filter((el) => labelOf(el) === targetText);
        if (matches.length === 0) {
          const lower = targetText.toLowerCase();
          matches = interactive.filter((el) => labelOf(el).toLowerCase() === lower);
        }
        if (matches.length === 0) {
          return { status: 'missing' };
        }

        const el = matches[0];
        let selector = '';
        if (el.id) {
          selector = `#${cssEscape(el.id)}`;
        } else {
          el.setAttribute('data-oc-click-target', '1');
          selector = '[data-oc-click-target="1"]';
        }
        return {
          status: 'ok',
          selector,
          tempAttr: !el.id,
          label: labelOf(el).slice(0, 120),
        };
      }, wanted);

      if (found.status !== 'ok') {
        return fail(`No visible interactive element matches text "${parameters.text}".`);
      }

      targetSelector = found.selector;
      label = found.label;
      try {
        await withAgentDialogPolicy(tab, parameters.dialog, () =>
          tab.page.locator(found.selector).first().click({ timeout: 10_000 }),
        );
      } finally {
        if (found.tempAttr) {
          await tab.page
            .evaluate(() => {
              document.querySelectorAll('[data-oc-click-target]').forEach((el) => el.removeAttribute('data-oc-click-target'));
            })
            .catch(() => undefined);
        }
      }
    }

    await tab.page.waitForLoadState('domcontentloaded', { timeout: 2_000 }).catch(() => undefined);
    if (tab.id === browserManager.activeTabId) {
      surfaceManager.notifyContentChanged();
    }

    return ok({
      clicked: targetSelector,
      label,
      url: tab.page.url() || 'about:blank',
    });
  } catch (err) {
    return fail(`Failed to click: ${formatError(err, 'click failed')}`);
  }
}

async function handleType(browserManager, surfaceManager, parameters) {
  const resolved = await browserManager.resolveTabForAction(parameters.tabId);
  if (resolved.error) {
    return fail(resolved.error);
  }
  const { tab } = resolved;

  try {
    const count = await tab.page.locator(parameters.selector).count();
    if (count === 0) {
      return fail(`No element matches "${parameters.selector}".`);
    }
    const locator = tab.page.locator(parameters.selector).first();
    await locator.fill(parameters.value, { timeout: 10_000 });

    if (parameters.submit) {
      await locator.press('Enter', { timeout: 5_000 });
      await tab.page.waitForLoadState('domcontentloaded', { timeout: 3_000 }).catch(() => undefined);
    }

    if (tab.id === browserManager.activeTabId) {
      surfaceManager.notifyContentChanged();
    }

    return ok({
      selector: parameters.selector,
      url: tab.page.url() || 'about:blank',
    });
  } catch (err) {
    return fail(`Failed to type into "${parameters.selector}": ${formatError(err, 'type failed')}`);
  }
}

async function handleSelect(browserManager, surfaceManager, parameters) {
  const resolved = await browserManager.resolveTabForAction(parameters.tabId);
  if (resolved.error) {
    return fail(resolved.error);
  }
  const { tab } = resolved;

  const byLabel = parameters.label !== undefined;
  const byValue = parameters.value !== undefined;
  if (byLabel === byValue) {
    return fail('Provide exactly one of "label" or "value" for browser.select.');
  }

  try {
    const check = await tab.page.evaluate(
      ({ selector, label, value }) => {
        const el = document.querySelector(selector);
        if (!el) {
          return { error: `No element matches "${selector}".` };
        }
        if (el.tagName.toLowerCase() !== 'select') {
          return { error: `Element "${selector}" is <${el.tagName.toLowerCase()}>, not a native <select>.` };
        }
        if (el.multiple) {
          return { error: `Select "${selector}" allows multiple selections; browser.select only supports single-value <select> elements.` };
        }
        if (el.disabled) {
          return { error: `Select "${selector}" is disabled.` };
        }

        const options = Array.from(el.options).map((opt, index) => ({
          index,
          label: (opt.label || opt.text || '').trim(),
          value: opt.value,
          disabled: Boolean(opt.disabled || opt.parentElement?.tagName === 'OPTGROUP' && opt.parentElement.disabled),
        }));

        const matches = label !== undefined
          ? options.filter((opt) => opt.label === label)
          : options.filter((opt) => opt.value === value);

        if (matches.length === 0) {
          const criterion = label !== undefined ? `label "${label}"` : `value "${value}"`;
          return { error: `No option in "${selector}" matches ${criterion}.` };
        }
        if (matches.length > 1) {
          const criterion = label !== undefined ? `label "${label}"` : `value "${value}"`;
          return { error: `Multiple options in "${selector}" match ${criterion}; selection is ambiguous.` };
        }
        if (matches[0].disabled) {
          return { error: `The matching option "${matches[0].label}" in "${selector}" is disabled.` };
        }

        return { match: matches[0] };
      },
      {
        selector: parameters.selector,
        label: parameters.label,
        value: parameters.value,
      },
    );

    if (check.error) {
      return fail(check.error);
    }

    await tab.page.locator(parameters.selector).first().selectOption({ index: check.match.index }, { timeout: 10_000 });
    if (tab.id === browserManager.activeTabId) {
      surfaceManager.notifyContentChanged();
    }

    return ok({
      selector: parameters.selector,
      label: check.match.label,
      value: check.match.value,
      url: tab.page.url() || 'about:blank',
    });
  } catch (err) {
    return fail(`Failed to select option in "${parameters.selector}": ${formatError(err, 'select failed')}`);
  }
}

async function handleScroll(browserManager, surfaceManager, parameters) {
  const resolved = await browserManager.resolveTabForAction(parameters.tabId);
  if (resolved.error) {
    return fail(resolved.error);
  }
  const { tab } = resolved;

  try {
    const result = await tab.page.evaluate(({ selector, direction }) => {
      if (selector) {
        const el = document.querySelector(selector);
        if (!el) {
          return { error: `No element matches "${selector}".` };
        }
        el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
      } else {
        const dir = direction || 'down';
        const step = Math.max(100, Math.round(window.innerHeight * 0.8));
        const scrollHeight = Math.max(
          document.body?.scrollHeight || 0,
          document.documentElement?.scrollHeight || 0,
        );
        const maxY = Math.max(0, scrollHeight - window.innerHeight);

        if (dir === 'top') {
          window.scrollTo(0, 0);
        } else if (dir === 'bottom') {
          window.scrollTo(0, maxY);
        } else if (dir === 'up') {
          window.scrollBy(0, -step);
        } else {
          window.scrollBy(0, step);
        }
      }

      const scrollY = Math.round(window.scrollY || document.documentElement.scrollTop || 0);
      const scrollHeight = Math.max(
        document.body?.scrollHeight || 0,
        document.documentElement?.scrollHeight || 0,
      );
      const maxScrollY = Math.max(0, Math.round(scrollHeight - window.innerHeight));

      return {
        scrollY,
        maxScrollY,
        atTop: scrollY <= 0,
        atBottom: scrollY >= maxScrollY - 1,
      };
    }, {
      selector: parameters.selector || null,
      direction: parameters.direction || null,
    });

    if (result.error) {
      return fail(result.error);
    }

    if (tab.id === browserManager.activeTabId) {
      surfaceManager.notifyContentChanged();
    }

    const data = {
      scrollY: result.scrollY,
      maxScrollY: result.maxScrollY,
      atTop: result.atTop,
      atBottom: result.atBottom,
    };
    if (parameters.selector) {
      data.scrolledTo = parameters.selector;
    } else if (parameters.direction) {
      data.direction = parameters.direction;
    }
    return ok(data);
  } catch (err) {
    return fail(`Failed to scroll: ${formatError(err, 'scroll failed')}`);
  }
}

async function handleHistory(browserManager, surfaceManager, parameters, direction) {
  const resolved = await browserManager.resolveTabForAction(parameters.tabId);
  if (resolved.error) {
    return fail(resolved.error);
  }
  const { tab } = resolved;

  try {
    if (direction === 'back') {
      await tab.page.goBack({ waitUntil: 'domcontentloaded', timeout: 15_000 });
    } else {
      await tab.page.goForward({ waitUntil: 'domcontentloaded', timeout: 15_000 });
    }
    if (tab.id === browserManager.activeTabId) {
      surfaceManager.notifyContentChanged();
    }
    return ok({
      url: tab.page.url() || 'about:blank',
      title: await tab.page.title().catch(() => ''),
    });
  } catch (err) {
    return fail(`Failed to navigate ${direction}: ${formatError(err, 'history navigation failed')}`);
  }
}

async function handleInspect(browserManager, parameters) {
  const resolved = await browserManager.resolveTabForAction(parameters.tabId);
  if (resolved.error) {
    return fail(resolved.error);
  }
  const { tab } = resolved;

  try {
    const inspected = await tab.page.evaluate(({ selector, styleProps }) => {
      const el = document.querySelector(selector);
      if (!el) {
        return { error: `No element matches "${selector}".` };
      }
      const rect = el.getBoundingClientRect();
      const computed = window.getComputedStyle(el);
      const styles = {};
      for (const prop of styleProps) {
        styles[prop] = String(computed[prop] ?? '');
      }
      const sensitiveAc = new Set(['current-password', 'new-password', 'one-time-code', 'cc-number', 'cc-csc']);
      const isSensitive =
        (el.tagName === 'INPUT' && (el.getAttribute('type') || 'text').toLowerCase() === 'password') ||
        ((el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') &&
          (el.getAttribute('autocomplete') || '')
            .toLowerCase()
            .split(/\s+/)
            .some((tok) => sensitiveAc.has(tok)));
      const safeValue = isSensitive ? '' : el.value || '';
      const label = (
        el.getAttribute('aria-label') ||
        el.innerText ||
        el.textContent ||
        safeValue ||
        el.getAttribute('title') ||
        ''
      )
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);

      const inViewport =
        rect.width > 0 &&
        rect.height > 0 &&
        rect.bottom > 0 &&
        rect.right > 0 &&
        rect.top < window.innerHeight &&
        rect.left < window.innerWidth;

      return {
        selector,
        tag: el.tagName.toLowerCase(),
        label,
        bounds: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
        inViewport,
        styles,
      };
    }, {
      selector: parameters.selector,
      styleProps: INSPECT_STYLE_PROPS,
    });

    if (inspected.error) {
      return fail(inspected.error);
    }
    return ok(inspected);
  } catch (err) {
    return fail(`Failed to inspect "${parameters.selector}": ${formatError(err, 'inspect failed')}`);
  }
}

async function handleCapture(browserManager, parameters) {
  const resolved = await browserManager.resolveTabForAction(parameters.tabId);
  if (resolved.error) {
    return fail(resolved.error);
  }
  const { tab } = resolved;

  try {
    const buffer = await tab.page.screenshot({ type: 'png', timeout: 15_000 });
    const size = tab.page.viewportSize() ?? browserManager.surfaceSize;
    return ok({
      base64: buffer.toString('base64'),
      mime: 'image/png',
      width: size.width,
      height: size.height,
      url: tab.page.url() || 'about:blank',
      title: await tab.page.title().catch(() => ''),
      viewport: { ...tab.viewport },
    });
  } catch (err) {
    return fail(`Failed to capture screenshot: ${formatError(err, 'capture failed')}`);
  }
}

async function handleResize(browserManager, surfaceManager, parameters) {
  const resolved = await browserManager.resolveTabForAction(parameters.tabId);
  if (resolved.error) {
    return fail(resolved.error);
  }
  const { tab } = resolved;

  try {
    const viewport = await browserManager.setTabViewport(tab, parameters.viewport);
    if (tab.id === browserManager.activeTabId) {
      await surfaceManager.handleViewportChanged();
    }
    return ok({ viewport: { ...viewport } });
  } catch (err) {
    return fail(`Failed to resize viewport: ${formatError(err, 'resize failed')}`);
  }
}

async function handleClose(browserManager, parameters, context) {
  await browserManager.ensureContext();

  let target;
  if (parameters.tabId !== undefined) {
    target = browserManager.getTab(parameters.tabId);
    if (!target) {
      return fail(`Unknown tabId "${parameters.tabId}".`);
    }
    if (!target.createdByAgent) {
      return fail(`Tab "${parameters.tabId}" was not opened by an agent and cannot be closed with browser.close.`);
    }
  } else {
    target = browserManager.findMostRecentAgentTab(context?.sessionId ?? null);
    if (!target) {
      return fail('No agent-opened tab is available to close.');
    }
  }

  await browserManager.closeTab(target.id);
  return ok({
    closed: true,
    tabId: target.id,
  });
}
