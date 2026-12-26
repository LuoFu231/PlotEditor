'use strict';

/* =========================================================================
 * PlotEditor · 内置 TO-DO 插件
 * - 节点上的 todo 字段（true 或备注字符串）由主程序读写
 * - 本插件注册独立的 TO-DO 标签页：查看 / 编辑备注 / 跳转 / 取消 / 清除全部
 * ========================================================================= */

(function (global) {
  const kernel = global.PlotKernel;
  if (!kernel) return;

  let container = null;
  let api = null;

  function readTodos() {
    try {
      if (typeof global.todoNodeIds !== 'function') return [];
      return global.todoNodeIds()
        .map(id => ({ id, node: typeof global.getNode === 'function' ? global.getNode(id) : null }))
        .filter(item => item.node);
    } catch (err) {
      return [];
    }
  }

  function jumpToNode(id) {
    if (typeof global.switchTab === 'function') global.switchTab('tree');
    if (typeof global.selectNode === 'function') global.selectNode(id, { center: true });
    else if (typeof global.revealNode === 'function') global.revealNode(id);
  }

  function updateTodoTabBadge() {
    const btn = document.querySelector('#tabs .tab[data-tab="todo"]');
    if (!btn) return;
    const count = readTodos().length;
    btn.textContent = count ? `TO-DO (${count})` : 'TO-DO';
    btn.title = count ? `TO-DO 列表（${count} 项）` : 'TO-DO 列表';
  }

  function renderTodoInto(target) {
    if (!target) return;
    target.replaceChildren();
    const items = readTodos();
    const wrap = document.createElement('div');
    wrap.className = 'todo-panel';

    const head = document.createElement('div');
    head.className = 'todo-head';
    const title = document.createElement('div');
    title.className = 'todo-title';
    title.textContent = `TO-DO 列表 · ${items.length} 项`;
    const clearBtn = document.createElement('button');
    clearBtn.className = 'btn small ghost';
    clearBtn.type = 'button';
    clearBtn.textContent = '清除全部';
    clearBtn.disabled = !items.length;
    clearBtn.addEventListener('click', async () => {
      const list = readTodos();
      if (!list.length) return;
      let ok = true;
      if (typeof global.askConfirm === 'function') {
        ok = await global.askConfirm('清除全部 TO-DO', `确定取消这 ${list.length} 个节点的 TO-DO 标记吗？`, '清除', true);
      } else if (typeof window.confirm === 'function') {
        ok = window.confirm(`确定取消这 ${list.length} 个节点的 TO-DO 标记吗？`);
      }
      if (!ok) return;
      if (typeof global.clearAllTodos === 'function') {
        global.clearAllTodos({ label: '清除全部 TO-DO' });
      } else if (typeof global.setNodeTodo === 'function') {
        for (const item of list) global.setNodeTodo(item.id, false, { label: '清除全部 TO-DO' });
      }
      if (typeof global.toast === 'function') global.toast('已清除全部 TO-DO', 'ok');
    });
    head.append(title, clearBtn);
    wrap.append(head);

    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-panel todo-empty';
      empty.textContent = '还没有 TO-DO。在画布上右键节点 →「标记 TO-DO」，或在此写一条备注。';
      wrap.append(empty);
      target.append(wrap);
      return;
    }

    const listEl = document.createElement('div');
    listEl.className = 'todo-list';
    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'todo-item';

      const done = document.createElement('button');
      done.className = 'btn small ghost todo-done';
      done.type = 'button';
      done.textContent = '✓';
      done.title = '取消 TO-DO 标记';
      done.addEventListener('click', () => {
        if (typeof global.setNodeTodo === 'function') global.setNodeTodo(item.id, false);
      });

      const main = document.createElement('div');
      main.className = 'todo-main';
      const idBtn = document.createElement('button');
      idBtn.className = 'todo-node-id';
      idBtn.type = 'button';
      idBtn.textContent = item.id;
      idBtn.title = '跳转到该节点';
      idBtn.addEventListener('click', () => jumpToNode(item.id));

      const noteInput = document.createElement('input');
      noteInput.className = 'todo-note-input';
      noteInput.type = 'text';
      noteInput.placeholder = '备注（留空表示仅标记）';
      noteInput.value = typeof item.node.todo === 'string' ? item.node.todo : '';
      noteInput.setAttribute('data-native-undo', '');
      noteInput.addEventListener('change', () => {
        if (typeof global.setNodeTodo === 'function') {
          global.setNodeTodo(item.id, noteInput.value, { label: '编辑 TO-DO 备注' });
        }
      });
      noteInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          noteInput.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          noteInput.value = typeof item.node.todo === 'string' ? item.node.todo : '';
          noteInput.blur();
        }
      });

      const go = document.createElement('button');
      go.className = 'btn small ghost todo-jump';
      go.type = 'button';
      go.textContent = '跳转';
      go.addEventListener('click', () => jumpToNode(item.id));

      main.append(idBtn, noteInput);
      row.append(done, main, go);
      listEl.append(row);
    }
    wrap.append(listEl);
    target.append(wrap);
  }

  function renderTodoView() {
    if (!container || !container.isConnected) return;
    renderTodoInto(container);
    updateTodoTabBadge();
  }

  global.renderTodoView = renderTodoView;
  global.updateTodoTabBadge = updateTodoTabBadge;

  kernel.registerBuiltin({
    id: 'builtin:todo',
    name: '内置 · TO-DO',
    description: '为节点打 TO-DO 标记 / 备注，并在独立标签页中查看、编辑、跳转 TO-DO 列表。',
    version: '1.0.0',
    protected: false,
    dependencies: ['core:editor'],
    apply(ctx) {
      ctx.registerTab({
        id: 'todo',
        title: 'TO-DO',
        description: 'TO-DO 列表',
        zone: 'center',
        render(el, a) {
          container = el;
          api = a;
          a.onCleanup(() => {
            if (container === el) {
              container = null;
              api = null;
            }
          });
          renderTodoInto(el);
          updateTodoTabBadge();
        },
        refresh(el) {
          renderTodoInto(el);
          updateTodoTabBadge();
        },
      });
      ctx.on('editor/todo-changed', () => {
        renderTodoView();
        updateTodoTabBadge();
      });
      ctx.effect(() => {
        if (global.renderTodoView === renderTodoView) delete global.renderTodoView;
        if (global.updateTodoTabBadge === updateTodoTabBadge) delete global.updateTodoTabBadge;
        container = null;
        api = null;
      });
      updateTodoTabBadge();
    },
  });

  global.PlotTodoPlugin = { id: 'builtin:todo' };
})(window);
