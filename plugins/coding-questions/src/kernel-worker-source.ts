/**
 * Self-contained persistent Python / IPython-style kernel worker.
 * - Duplicates stdout/stdin fds at boot so user prints and C/C++ library writes
 *   (e.g. PyTorch / OpenMP on fd 1/2) stream cleanly without corrupting JSONL framing.
 * - Executes cells in a persistent `user_ns` with AST last-expression display (`Out[n]`, `_`),
 *   built-in `%whos` / `%timeit` / `%reset` / `obj?` support, PyTorch/NumPy tensor metadata pills,
 *   clean `<puzzle>` tracebacks, matplotlib PNG auto-capture, and isolated `run_checks` frames.
 */
export const KERNEL_WORKER_PY = String.raw`
import ast
import base64
import copy
import inspect
import io
import json
import os
import signal
import sys
import time
import traceback

os.environ.setdefault("MPLBACKEND", "Agg")
os.environ.setdefault("OMP_NUM_THREADS", "2")
os.environ.setdefault("MKL_NUM_THREADS", "2")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "2")

try:
    with open("/proc/self/oom_score_adj", "w", encoding="utf-8") as _oom:
        _oom.write("500")
except Exception:
    pass

# Isolate JSONL protocol on duplicated fds before redirecting stdout/stderr.
_proto_in = os.fdopen(os.dup(0), "r", encoding="utf-8", errors="replace")
_proto_out = os.fdopen(os.dup(1), "w", encoding="utf-8", buffering=1, errors="replace")
_devnull_in = open(os.devnull, "r", encoding="utf-8")
os.dup2(_devnull_in.fileno(), 0)
sys.stdin = _devnull_in

_current_run_id = None
_STREAM_LIMIT = 65536


def _emit(payload):
    try:
        _proto_out.write(json.dumps(payload, ensure_ascii=False) + "\n")
        _proto_out.flush()
    except Exception:
        pass


class _StreamForwarder(io.TextIOBase):
    def __init__(self, stream_name):
        super().__init__()
        self._name = stream_name
        self.buffer_chunks = []
        self.total_bytes = 0
        self.truncated = False

    def reset(self):
        self.buffer_chunks = []
        self.total_bytes = 0
        self.truncated = False

    def write(self, s):
        if not isinstance(s, str):
            s = str(s)
        if not s:
            return 0
        encoded = s.encode("utf-8", errors="replace")
        remaining = _STREAM_LIMIT - self.total_bytes
        if remaining > 0:
            if len(encoded) <= remaining:
                kept = s
                self.total_bytes += len(encoded)
            else:
                kept = encoded[:remaining].decode("utf-8", errors="ignore")
                self.total_bytes = _STREAM_LIMIT
                self.truncated = True
            self.buffer_chunks.append(kept)
            if _current_run_id is not None:
                _emit({"event": "stream", "runId": _current_run_id, "stream": self._name, "text": kept})
        else:
            self.truncated = True
        return len(s)

    def flush(self):
        pass

    def getvalue(self):
        return "".join(self.buffer_chunks)


_stdout_fwd = _StreamForwarder("stdout")
_stderr_fwd = _StreamForwarder("stderr")
sys.stdout = _stdout_fwd
sys.stderr = _stderr_fwd


def _new_namespace():
    ns = {
        "__name__": "__main__",
        "__doc__": None,
        "__package__": None,
        "__builtins__": __builtins__,
        "In": [""],
        "Out": {},
    }
    return ns


_user_ns = _new_namespace()
_exec_count = 0


def _configure_torch_if_loaded():
    torch_mod = sys.modules.get("torch")
    if torch_mod is not None:
        try:
            if not getattr(_configure_torch_if_loaded, "_done", False):
                torch_mod.set_num_threads(2)
                torch_mod.set_printoptions(threshold=120, edgeitems=3)
                _configure_torch_if_loaded._done = True
        except Exception:
            pass


def _describe_value(val):
    t = type(val)
    mod = getattr(t, "__module__", "")
    tname = getattr(t, "__name__", str(t))
    full_type = f"{mod}.{tname}" if mod and mod != "builtins" else tname

    # PyTorch Tensor / Parameter
    if mod.startswith("torch") and hasattr(val, "shape") and hasattr(val, "dtype"):
        try:
            shape = [int(d) for d in val.shape]
            dtype = str(val.dtype).replace("torch.", "")
            device = str(getattr(val, "device", "cpu"))
            req_grad = bool(getattr(val, "requires_grad", False))
            stats = None
            numel = int(val.numel()) if hasattr(val, "numel") else 0
            if 0 < numel <= 2_000_000:
                torch_mod = sys.modules.get("torch")
                if torch_mod is not None:
                    detached = val.detach()
                    nan_cnt = int(torch_mod.isnan(detached).sum().item()) if detached.is_floating_point() else 0
                    if detached.is_floating_point():
                        stats = {
                            "min": round(float(detached.min().item()), 4),
                            "max": round(float(detached.max().item()), 4),
                            "mean": round(float(detached.mean().item()), 4),
                            "nanCount": nan_cnt,
                        }
            return {
                "kind": "tensor",
                "lib": "torch",
                "type": full_type,
                "dtype": dtype,
                "shape": shape,
                "device": device,
                "requiresGrad": req_grad,
                "stats": stats,
                "shapeOrLen": f"shape={tuple(shape)}, dtype={dtype}",
            }
        except Exception:
            pass

    # NumPy ndarray
    if mod.startswith("numpy") and hasattr(val, "shape") and hasattr(val, "dtype"):
        try:
            shape = [int(d) for d in val.shape]
            dtype = str(val.dtype)
            return {
                "kind": "ndarray",
                "lib": "numpy",
                "type": full_type,
                "dtype": dtype,
                "shape": shape,
                "shapeOrLen": f"shape={tuple(shape)}, dtype={dtype}",
            }
        except Exception:
            pass

    shape_or_len = None
    if isinstance(val, (str, bytes, list, tuple, dict, set)):
        try:
            shape_or_len = f"len={len(val)}"
        except Exception:
            pass
    elif hasattr(val, "__len__") and not inspect.isclass(val):
        try:
            shape_or_len = f"len={len(val)}"
        except Exception:
            pass

    return {"kind": "scalar", "type": full_type, "shapeOrLen": shape_or_len}


def _safe_repr(val, limit=4000):
    try:
        r = repr(val)
    except Exception as exc:
        r = f"<repr error: {exc}>"
    if len(r) > limit:
        return r[:limit] + f"... [+{len(r) - limit} chars]"
    return r


def _inspect_namespace(max_items=24):
    ignored = {"__name__", "__doc__", "__package__", "__loader__", "__spec__", "__builtins__", "In", "Out"}
    items = []
    for name in list(_user_ns.keys()):
        if name in ignored or name.startswith("_"):
            continue
        val = _user_ns[name]
        if inspect.ismodule(val):
            continue
        meta = _describe_value(val)
        if inspect.isclass(val):
            preview = f"class {name}"
            kind_type = "class"
        elif inspect.isfunction(val):
            try:
                preview = f"def {name}{inspect.signature(val)}"
            except Exception:
                preview = f"def {name}(...)"
            kind_type = "function"
        else:
            preview = _safe_repr(val, 96).replace("\n", " ")
            kind_type = meta["type"]
        items.append({
            "name": name,
            "type": kind_type,
            "shapeOrLen": meta.get("shapeOrLen"),
            "preview": preview,
        })
    items.reverse()
    return items[:max_items]


def _capture_figures():
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is None:
        return []
    figs = []
    try:
        fignums = list(plt.get_fignums())
        for num in fignums[:4]:
            fig = plt.figure(num)
            buf = io.BytesIO()
            fig.savefig(buf, format="png", dpi=132, bbox_inches="tight")
            b64 = base64.b64encode(buf.getvalue()).decode("ascii")
            figs.append(f"data:image/png;base64,{b64}")
        if fignums:
            plt.close("all")
    except Exception:
        pass
    return figs


def _format_learner_exception(exc, filename="<puzzle>"):
    etype = type(exc).__name__
    msg = str(exc)
    if isinstance(exc, SyntaxError):
        lineno = getattr(exc, "lineno", None)
        text_line = (getattr(exc, "text", "") or "").rstrip("\n")
        offset = getattr(exc, "offset", None)
        caret = (" " * max(0, (offset or 1) - 1) + "^") if offset else ""
        parts = [f"  File \"{filename}\", line {lineno}"]
        if text_line:
            parts.append(f"    {text_line}")
        if caret:
            parts.append(f"    {caret}")
        parts.append(f"{etype}: {msg}")
        return {"errorType": etype, "message": msg, "line": lineno, "traceback": "\n".join(parts)}

    tb_entries = traceback.extract_tb(exc.__traceback__)
    kept = []
    puzzle_line = None
    seen_user_frame = False
    for frame in tb_entries:
        if frame.filename.startswith("<puzzle") or frame.filename == "<check>":
            seen_user_frame = True
            if puzzle_line is None and frame.filename.startswith("<puzzle"):
                puzzle_line = frame.lineno
        if seen_user_frame:
            kept.append(frame)
    if not kept:
        kept = tb_entries[-3:]
    formatted_frames = "".join(traceback.format_list(kept))
    full = f"Traceback (most recent call last):\n{formatted_frames}{etype}: {msg}"
    return {"errorType": etype, "message": msg, "line": puzzle_line, "traceback": full}


def _handle_magic_or_help(code):
    stripped = code.strip()
    if stripped == "%whos":
        summary = _inspect_namespace(40)
        if not summary:
            print("Interactive namespace is empty.")
        else:
            print(f"{'Variable':<22} {'Type':<18} {'Data/Info'}")
            print("-" * 68)
            for item in summary:
                info = f"{item['shapeOrLen']} · {item['preview']}" if item.get("shapeOrLen") else item["preview"]
                print(f"{item['name']:<22} {item['type']:<18} {info}")
        return True, None
    if stripped == "%reset":
        _user_ns.clear()
        _user_ns.update(_new_namespace())
        print("Interactive namespace reset.")
        return True, None
    if stripped.startswith("%timeit "):
        expr = stripped[len("%timeit "):].strip()
        t0 = time.perf_counter()
        iters = 0
        elapsed = 0.0
        while elapsed < 0.2 and iters < 10000:
            eval(compile(expr, "<puzzle>", "eval"), _user_ns)
            iters += 1
            elapsed = time.perf_counter() - t0
        avg_us = (elapsed / max(1, iters)) * 1e6
        unit = f"{avg_us:.1f} µs" if avg_us < 1000 else f"{avg_us / 1000:.2f} ms"
        print(f"{unit} per loop ({iters} loops)")
        return True, None
    if "\n" not in stripped and stripped.endswith("?") and not stripped.endswith("??"):
        target = stripped[:-1].strip()
        if target:
            obj = eval(compile(target, "<puzzle>", "eval"), _user_ns)
            sig = ""
            try:
                sig = f"{target}{inspect.signature(obj)}\n"
            except Exception:
                pass
            doc = inspect.getdoc(obj) or "No docstring available."
            print(f"Type: {type(obj).__name__}\n{sig}\n{doc}")
            return True, None
    return False, None


def _timeout_handler(_signum, _frame):
    raise TimeoutError("Cell execution timed out.")


def _exec_cell(code, count_execution=True, timeout_sec=20.0, filename="<puzzle>"):
    global _exec_count
    _stdout_fwd.reset()
    _stderr_fwd.reset()
    t0 = time.perf_counter()

    if count_execution:
        _exec_count += 1
        while len(_user_ns["In"]) <= _exec_count:
            _user_ns["In"].append("")
        _user_ns["In"][_exec_count] = code
    cur_num = _exec_count

    if timeout_sec and timeout_sec > 0:
        signal.signal(signal.SIGALRM, _timeout_handler)
        signal.setitimer(signal.ITIMER_REAL, float(timeout_sec))

    out_repr = None
    out_meta = None
    status = "ok"
    err_info = None

    try:
        handled, _ = _handle_magic_or_help(code)
        if not handled:
            tree = ast.parse(code, filename=filename, mode="exec")
            lines = [ln.strip() for ln in code.splitlines() if ln.strip() and not ln.strip().startswith("#")]
            suppress_out = bool(lines and lines[-1].endswith(";"))
            last_expr = None
            if tree.body and isinstance(tree.body[-1], ast.Expr) and not suppress_out:
                last_expr = tree.body.pop()
            if tree.body:
                exec(compile(tree, filename, "exec"), _user_ns)
            if last_expr is not None:
                expr_ast = ast.Expression(last_expr.value)
                ast.fix_missing_locations(expr_ast)
                val = eval(compile(expr_ast, filename, "eval"), _user_ns)
                if val is not None:
                    if count_execution:
                        _user_ns["Out"][cur_num] = val
                        _user_ns["_"] = val
                    out_repr = _safe_repr(val, 6000)
                    out_meta = _describe_value(val)
        _configure_torch_if_loaded()
    except KeyboardInterrupt:
        status = "interrupted"
        err_info = {"errorType": "KeyboardInterrupt", "message": "Execution interrupted by user.", "line": None, "traceback": "KeyboardInterrupt: Execution interrupted by user."}
    except TimeoutError as exc:
        status = "timeout"
        err_info = _format_learner_exception(exc, filename)
    except BaseException as exc:
        status = "error"
        err_info = _format_learner_exception(exc, filename)
    finally:
        if timeout_sec and timeout_sec > 0:
            signal.setitimer(signal.ITIMER_REAL, 0)

    figs = _capture_figures()
    duration_ms = round((time.perf_counter() - t0) * 1000, 1)
    return {
        "status": status,
        "executionCount": cur_num,
        "stdout": _stdout_fwd.getvalue(),
        "stderr": _stderr_fwd.getvalue(),
        "stdoutTruncated": _stdout_fwd.truncated,
        "stderrTruncated": _stderr_fwd.truncated,
        "outRepr": out_repr,
        "outMeta": out_meta,
        "error": err_info,
        "figures": figs,
        "globals": _inspect_namespace(24),
        "durationMs": duration_ms,
    }


def _clone_for_check_ns():
    cloned = {}
    for k, v in _user_ns.items():
        if isinstance(v, (list, dict, set)) and len(v) <= 100_000:
            try:
                cloned[k] = copy.copy(v)
                continue
            except Exception:
                pass
        cloned[k] = v
    return cloned


def _run_checks(check_code, answer_code=None, cwd=None, timeout_sec=20.0):
    _stdout_fwd.reset()
    _stderr_fwd.reset()
    t0 = time.perf_counter()

    if cwd:
        try:
            os.makedirs(cwd, exist_ok=True)
            os.chdir(cwd)
            if answer_code is not None:
                with open(os.path.join(cwd, "answer.txt"), "w", encoding="utf-8") as af:
                    af.write(answer_code)
        except Exception:
            pass

    check_ns = _clone_for_check_ns()
    if answer_code is not None:
        check_ns["ANSWER_CODE"] = answer_code

    torch_mod = sys.modules.get("torch")
    rng_ctx = torch_mod.random.fork_rng() if (torch_mod is not None and hasattr(torch_mod, "random")) else None
    if rng_ctx is not None:
        rng_ctx.__enter__()

    if timeout_sec and timeout_sec > 0:
        signal.signal(signal.SIGALRM, _timeout_handler)
        signal.setitimer(signal.ITIMER_REAL, float(timeout_sec))

    items = []
    overall = "passed"
    err_info = None

    try:
        tree = ast.parse(check_code, filename="<check>", mode="exec")
        top_asserts = [isinstance(node, ast.Assert) for node in tree.body]
        if any(top_asserts):
            for idx, node in enumerate(tree.body):
                if isinstance(node, ast.Assert):
                    test_expr = ast.unparse(node.test) if hasattr(ast, "unparse") else f"Check {len(items) + 1}"
                    const_msg = (
                        node.msg.value.strip()
                        if isinstance(node.msg, ast.Constant) and isinstance(node.msg.value, str)
                        else ""
                    )
                    _fail_tokens = (
                        "mismatch", "expected", "got ", "got:", "failed", "error",
                        "must ", "should ", "missing", "wrong", "invalid", "!=",
                        "instead", "did not", "doesn't", "does not",
                    )
                    positive_label = (
                        const_msg
                        if const_msg and not any(tok in const_msg.lower() for tok in _fail_tokens)
                        else ""
                    )
                    mod_single = ast.Module(body=[node], type_ignores=[])
                    try:
                        exec(compile(mod_single, "<check>", "exec"), check_ns)
                        pass_label = positive_label or test_expr
                        items.append({"id": f"check_{len(items)+1}", "label": pass_label[:140], "passed": True})
                    except AssertionError as aerr:
                        overall = "failed"
                        diag = str(aerr) or f"Assertion failed: {test_expr}"
                        items.append({"id": f"check_{len(items)+1}", "label": test_expr[:140], "passed": False, "diagnostic": diag[:220]})
                else:
                    mod_stmt = ast.Module(body=[node], type_ignores=[])
                    exec(compile(mod_stmt, "<check>", "exec"), check_ns)
            if overall == "passed" and any(not it["passed"] for it in items):
                overall = "failed"
        else:
            exec(compile(tree, "<check>", "exec"), check_ns)
            items.append({"id": "check_1", "label": "Verification script", "passed": True})
    except SystemExit as sexit:
        code = sexit.code
        if code in (None, 0):
            items.append({"id": "check_exit", "label": "Verification script", "passed": True})
        else:
            overall = "failed"
            items.append({"id": "check_exit", "label": "Verification script", "passed": False, "diagnostic": f"Exited with code {code}"})
    except AssertionError as aerr:
        overall = "failed"
        err_info = _format_learner_exception(aerr, "<check>")
        items.append({"id": "check_assert", "label": "Assertion check", "passed": False, "diagnostic": (str(aerr) or "AssertionError")[:220]})
    except KeyboardInterrupt:
        overall = "error"
        err_info = {"errorType": "KeyboardInterrupt", "message": "Check interrupted.", "line": None, "traceback": "KeyboardInterrupt"}
    except TimeoutError as terr:
        overall = "error"
        err_info = _format_learner_exception(terr, "<check>")
    except BaseException as exc:
        overall = "failed"
        err_info = _format_learner_exception(exc, "<check>")
        items.append({"id": "check_err", "label": type(exc).__name__, "passed": False, "diagnostic": f"{type(exc).__name__}: {exc}"[:220]})
    finally:
        if timeout_sec and timeout_sec > 0:
            signal.setitimer(signal.ITIMER_REAL, 0)
        if rng_ctx is not None:
            try:
                rng_ctx.__exit__(None, None, None)
            except Exception:
                pass
        if cwd:
            try:
                ans_path = os.path.join(cwd, "answer.txt")
                if os.path.exists(ans_path):
                    os.remove(ans_path)
            except Exception:
                pass

    passed_cnt = sum(1 for it in items if it.get("passed"))
    if overall == "failed" and passed_cnt > 0:
        check_status = "partial"
    else:
        check_status = overall

    return {
        "status": overall,
        "checkStatus": check_status,
        "items": items,
        "stdout": _stdout_fwd.getvalue(),
        "stderr": _stderr_fwd.getvalue(),
        "stdoutTruncated": _stdout_fwd.truncated,
        "stderrTruncated": _stderr_fwd.truncated,
        "error": err_info,
        "durationMs": round((time.perf_counter() - t0) * 1000, 1),
    }


_emit({"event": "ready", "pid": os.getpid(), "version": sys.version.split()[0]})

for _line in _proto_in:
    _line = _line.strip()
    if not _line:
        continue
    try:
        _req = json.loads(_line)
    except Exception as _parse_err:
        _emit({"event": "protocol_error", "message": str(_parse_err)})
        continue

    _op = _req.get("op")
    _req_id = _req.get("id")
    _current_run_id = _req_id

    try:
        if _op == "ping":
            _emit({"event": "result", "id": _req_id, "ok": True, "globals": _inspect_namespace(24), "executionCount": _exec_count})
        elif _op == "chdir":
            _dir = _req.get("cwd")
            if _dir:
                os.makedirs(_dir, exist_ok=True)
                os.chdir(_dir)
            _emit({"event": "result", "id": _req_id, "ok": True, "cwd": os.getcwd()})
        elif _op == "reset":
            _user_ns.clear()
            _user_ns.update(_new_namespace())
            _exec_count = 0
            _emit({"event": "result", "id": _req_id, "ok": True, "globals": [], "executionCount": 0})
        elif _op == "exec":
            _res = _exec_cell(
                _req.get("code", ""),
                count_execution=bool(_req.get("countExecution", True)),
                timeout_sec=float(_req.get("timeoutSec", 25.0)),
                filename=_req.get("filename", "<puzzle>"),
            )
            _emit({"event": "result", "id": _req_id, "ok": True, "data": _res})
        elif _op == "check":
            _res = _run_checks(
                _req.get("checkCode", ""),
                answer_code=_req.get("answerCode"),
                cwd=_req.get("cwd"),
                timeout_sec=float(_req.get("timeoutSec", 25.0)),
            )
            _emit({"event": "result", "id": _req_id, "ok": True, "data": _res})
        elif _op == "inspect":
            _emit({"event": "result", "id": _req_id, "ok": True, "data": {"globals": _inspect_namespace(32), "executionCount": _exec_count}})
        else:
            _emit({"event": "result", "id": _req_id, "ok": False, "error": f"Unknown op: {_op}"})
    except BaseException as _fatal:
        _emit({"event": "result", "id": _req_id, "ok": False, "error": f"{type(_fatal).__name__}: {_fatal}"})
    finally:
        _current_run_id = None
`;
