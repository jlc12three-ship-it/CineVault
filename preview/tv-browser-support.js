// webOS 5 uses Chromium 68. The build lowers newer syntax and these fill the APIs CineVault uses.
(function (root) {
  if (typeof root.globalThis === 'undefined') root.globalThis = root;
  if (!Element.prototype.replaceChildren) {
    Object.defineProperty(Element.prototype, 'replaceChildren', {
      configurable: true, writable: true,
      value: function (...children) {
        const contents = document.createDocumentFragment();
        contents.append(...children);
        while (this.firstChild) this.removeChild(this.firstChild);
        this.appendChild(contents);
      }
    });
  }
  if (!Array.prototype.flatMap) {
    Object.defineProperty(Array.prototype, 'flatMap', {
      configurable: true, writable: true,
      value: function (callback, thisArg) {
        return this.reduce((result, value, index, array) => {
          const mapped = callback.call(thisArg, value, index, array);
          if (Array.isArray(mapped)) mapped.forEach(item => result.push(item));
          else result.push(mapped);
          return result;
        }, []);
      }
    });
  }
  if (!Object.fromEntries) {
    Object.defineProperty(Object, 'fromEntries', {
      configurable: true, writable: true,
      value: function (entries) {
        const result = {};
        for (const [key, value] of entries) {
          Object.defineProperty(result, key, { configurable: true, enumerable: true, writable: true, value });
        }
        return result;
      }
    });
  }
})(window);
