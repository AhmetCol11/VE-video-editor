"""Vokal modelini 8 GB ekran kartlarında çalışacak hale getirir (yalnız kurulumda bir kez).

Özgün modelde zaman katmanları 60 frekans bandını tek seferde işler; ara tablolar belleği
taşırır ve Windows ekran kartını sıfırlar. Bantlar bu katmanlarda birbirinden bağımsız olduğu
için model katman katman bölünür ve bantlar küçük gruplar halinde verilir. Ağırlıklar ve
sonuç değişmez.

Kullanım: python prepare_model.py models/vocals.onnx models/vocals   (pip install onnx gerekir)
"""
import json
import os
import sys
import tempfile

import numpy as np
import onnx
import onnxruntime as ort
from onnx import helper, numpy_helper

GROUP = {60: 4, 801: 89}  # katmana giren parti boyu -> tek seferde işlenecek


def simplify(path):
    with tempfile.TemporaryDirectory() as d:
        out = os.path.join(d, "m.onnx")
        o = ort.SessionOptions()
        o.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
        o.optimized_model_filepath = out
        ort.InferenceSession(path, o, providers=["CPUExecutionProvider"])
        return onnx.shape_inference.infer_shapes(onnx.load(out))


class Cutter:
    def __init__(self, model, folder):
        self.model, self.folder = model, folder
        g = model.graph
        self.nodes = list(g.node)
        self.inits = {i.name: i for i in g.initializer}
        self.info = {v.name: v for v in list(g.value_info) + list(g.input) + list(g.output)}
        self.maker = {o: n for n in self.nodes for o in n.output}
        os.makedirs(folder, exist_ok=True)

    def shape(self, name):
        return [d.dim_value for d in self.info[name].type.tensor_type.shape.dim]

    def between(self, starts, ends):
        """ends'i starts'tan üreten düğümler, özgün sırayla"""
        keep, todo = set(), list(ends)
        while todo:
            t = todo.pop()
            n = self.maker.get(t)
            if t in starts or n is None or n.output[0] in keep:
                continue
            keep.add(n.output[0])
            todo += [i for i in n.input if i]
        return [n for n in self.nodes if n.output[0] in keep]

    def save(self, name, nodes, starts, ends, extra=(), shapes=None):
        used = {i for n in nodes for i in n.input}
        value = lambda t: helper.make_tensor_value_info(t, 1, (shapes or {}).get(t) or self.shape(t))
        replaced = {e.name for e in extra}
        inits = [self.inits[i] for i in used if i in self.inits and i not in replaced] + list(extra)
        graph = helper.make_graph(nodes, name, [value(t) for t in starts], [value(t) for t in ends], inits)
        m = helper.make_model(graph, opset_imports=self.model.opset_import, ir_version=self.model.ir_version)
        onnx.save(m, os.path.join(self.folder, name + ".onnx"))

    def layer(self, prefix):
        """Katmanın tek giriş ve çıkış tensörü"""
        inside = {o for n in self.nodes if n.name.startswith(prefix) for o in n.output}
        first = next(n for n in self.nodes if n.name.startswith(prefix) and any(i not in self.inits for i in n.input))
        start = next(i for i in first.input if i not in self.inits)
        for n in self.nodes:
            if n.name.startswith("/model/") and not n.name.startswith(prefix):
                for i in n.input:
                    if i in inside and n.op_type != "Gemm":
                        end = i
        return start, end

    def regroup(self, name, start, end):
        batch, length, width = self.shape(start)
        size = GROUP[batch]
        nodes, extra = [], []
        alias = {}
        for n in self.between({start}, [end]):
            n = onnx.NodeProto.FromString(n.SerializeToString())
            for k, i in enumerate(n.input):
                n.input[k] = alias.get(i, i)
            if n.op_type == "Expand":  # bölme zaten yayınım yapar
                alias[n.output[0]] = n.input[0]
                continue
            if n.op_type == "Reshape":
                key = n.output[0] + "/shape"
                extra.append(numpy_helper.from_array(np.array([-1] + self.shape(n.output[0])[1:], np.int64), key))
                n.input[1] = key
            if n.op_type == "Einsum":
                eq = helper.get_attribute_value(n.attribute[0]).decode().replace(" ", "")
                if eq == "bhid,bhjd->bhij":
                    t = n.output[0] + "/kt"
                    nodes.append(helper.make_node("Transpose", [n.input[1]], [t], perm=[0, 1, 3, 2]))
                    n = helper.make_node("MatMul", [n.input[0], t], n.output)
                elif eq == "bhij,bhjd->bhid":
                    n = helper.make_node("MatMul", list(n.input), n.output)
                else:
                    raise ValueError(eq)
            nodes.append(n)
        dims = [size, length, width]
        self.save(name, nodes, [start], [end], extra, {start: dims, end: dims})
        print(name, len(nodes), [batch, length, width], "->", dims, flush=True)


if __name__ == "__main__":
    c = Cutter(simplify(sys.argv[1]), sys.argv[2])
    ends = [c.layer(f"/model/layers.{i}.{k}/") for i in range(6) for k in (0, 1)]
    for (a, b), (i, k) in zip(ends, [(i, k) for i in range(6) for k in (0, 1)]):
        c.regroup(f"layer{i}{'tf'[k]}", a, b)
    first, last = ends[0][0], ends[-1][1]
    # Maskeler ekran kartında, ters STFT işlemcide: ters evrişim kartı kilitliyor
    inside = {o for n in c.nodes if "mask_estimator" in n.name for o in n.output}
    mask = [i for n in c.nodes if "mask_estimator" not in n.name for i in n.input if i in inside][-1]
    c.save("mask", c.between({last}, [mask]), [last], [mask])
    # Son bölüm, baştaki STFT'yi maskeyle çarpmak için yeniden hesaplar
    c.save("head", c.between({"mix"}, [first]), ["mix"], [first])
    c.save("tail", c.between({"mix", mask}, ["sources"]), ["mix", mask], ["sources"])
    with open(os.path.join(c.folder, "parts.json"), "w") as f:
        json.dump({"time": GROUP[60], "freq": GROUP[801], "layers": 6}, f)
    print("head", c.shape(first), "mask", c.shape(last), "->", c.shape(mask))
