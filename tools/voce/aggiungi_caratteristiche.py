"""
Aggiunge al modello della voce una seconda uscita, "features" [lotto, 48, uscite]: quello che il modello "sente"
prima dell'ultimo strato. La regia la usa per l'affinamento sulla libreria (una piccola testa in più, vedi
src/core/voceTesta.ts) senza toccare il resto del modello.

Uso:  python aggiungi_caratteristiche.py <voce.onnx>
"""
import sys

import onnx


def aggiungi(percorso: str) -> None:
    m = onnx.load(percorso)
    g = m.graph
    if any(o.name == "features" for o in g.output):
        return
    ultimo = next(n for n in g.node if "voice" in n.output or any(o == "voice" for o in n.output))
    # l'uscita "voice" viene dall'ultima conv seguita da un taglio: si risale alla conv
    nomi = {o: n for n in g.node for o in n.output}
    n = ultimo
    while n.op_type != "Conv":
        n = nomi[n.input[0]]
    entrata = n.input[0]
    ident = onnx.helper.make_node("Identity", [entrata], ["features"])
    g.node.append(ident)
    g.output.append(onnx.helper.make_tensor_value_info("features", onnx.TensorProto.FLOAT, ["lotto", 48, "uscite"]))
    onnx.checker.check_model(m)
    onnx.save(m, percorso)


if __name__ == "__main__":
    aggiungi(sys.argv[1])
