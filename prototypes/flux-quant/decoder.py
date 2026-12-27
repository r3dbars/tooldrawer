"""Small CPU replica of the preview VAE for sensitivity checks on synthetic latents."""
import torch
import torch.nn.functional as F
import numpy as np

from packed import META, pack, unpack


def decode(source, z, bits=None, prefixes=("",)):
    def tensor(name):
        shape = META[name][0]
        values = []
        for block in source.rows(name):
            if bits and len(shape) > 1 and name.startswith(prefixes):
                block = unpack(pack(block, bits), bits)
            values.append(block.reshape(-1))
        return torch.from_numpy(np.concatenate(values).reshape(shape))

    def conv(x, name):
        w = tensor(name + ".weight")
        if w.ndim == 2:
            w = w[:, :, None, None]
        return F.conv2d(x, w, tensor(name + ".bias"), padding=w.shape[-1] // 2)

    def norm(x, name):
        return F.group_norm(x, 32, tensor(name + ".weight"), tensor(name + ".bias"), 1e-6)

    def resnet(x, name):
        y = conv(F.silu(norm(x, name + ".norm1")), name + ".conv1")
        y = conv(F.silu(norm(y, name + ".norm2")), name + ".conv2")
        if x.size(1) != y.size(1):
            x = conv(x, name + ".conv_shortcut")
        return x + y

    x = z * (tensor("bn.running_var") + 1e-4).sqrt() + tensor("bn.running_mean")
    x = F.pixel_shuffle(x.permute(0, 3, 1, 2), 2)
    x = conv(conv(x, "post_quant_conv"), "decoder.conv_in")
    x = resnet(x, "decoder.mid_block.resnets.0")
    attn = "decoder.mid_block.attentions.0."
    y = norm(x, attn + "group_norm")
    q, k, v = [conv(y, attn + "to_" + key).flatten(2) for key in "qkv"]
    prob = (q.transpose(1, 2) @ k / q.size(1)**0.5).softmax(dim=-1)
    x = x + conv((v @ prob.transpose(1, 2)).reshape_as(x), attn + "to_out.0")
    x = resnet(x, "decoder.mid_block.resnets.1")
    for i in range(4):
        prefix = f"decoder.up_blocks.{i}."
        for j in range(3):
            x = resnet(x, prefix + f"resnets.{j}")
        if i < 3:
            x = conv(F.interpolate(x, scale_factor=2, mode="nearest"), prefix + "upsamplers.0.conv")
    rgb = conv(F.silu(norm(x, "decoder.conv_norm_out")), "decoder.conv_out")
    if not torch.isfinite(rgb).all():
        raise ValueError("nonfinite decoder result")
    return ((rgb + 1) * 127.5).round().clamp(0, 255).numpy()


@torch.inference_mode()
def sensitivity(source):
    torch.set_num_threads(1)
    rng = np.random.default_rng(2602)
    z = torch.from_numpy(rng.standard_normal((3, 4, 4, 128), dtype=np.float32))
    ref = decode(source, z)

    def compare(x):
        diff = np.abs(x - ref)
        return dict(mae=float(diff.mean()), p95=float(np.percentile(diff, 95)),
                    max=float(diff.max()), perLatentMAE=diff.mean((1, 2, 3)).tolist())

    results = {"repeat": compare(decode(source, z))}
    for bits in (8, 4):
        for stage, paths in {
            "input": ("post_quant_conv.", "decoder.conv_in."),
            "mid": ("decoder.mid_block.",),
            "up": ("decoder.up_blocks.",),
            "output": ("decoder.conv_out.",),
            "all": ("",),
        }.items():
            results[f"q{bits}_{stage}"] = compare(decode(source, z, bits, paths))
    return results
