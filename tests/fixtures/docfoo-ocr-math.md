query with all keys, divide each by \\(\\sqrt\{d\_k\}\\), and apply a softmax function to obtain the weights on the values.

In practice, we compute the attention function on a set of queries simultaneously, packed together into a matrix \\(Q\\). The keys and values are also packed together into matrices \\(K\\) and \\(V\\). We compute the matrix of outputs as:

$$
Attention(Q, K, V) = softmax\left(\frac{QK^T}{\sqrt{d_k}}\right)V\tag{1}
$$

⁴To illustrate why the dot products get large, assume that the components of \\(q\\) and \\(k\\) are independent random variables with mean 0 and variance 1. Then their dot product, \\(q \\cdot k = \\sum\_\{i=1\}^\{d\_k\} q\_i k\_i\\), has mean 0 and variance \\(d\_k\\).

---

$$
where head_i = Attention(QW_i^Q, KW_i^K, VW_i^V)
$$

Where the projections are parameter matrices \\(W\_i^Q \\in \\mathbb\{R\}^\{d\_\{\\text\{model\}\} \\times d\_k\}\\), \\(W\_i^K \\in \\mathbb\{R\}^\{d\_\{\\text\{model\}\} \\times d\_k\}\\), \\(W\_i^V \\in \\mathbb\{R\}^\{d\_\{\\text\{model\}\} \\times d\_v\}\\) and \\(W^O \\in \\mathbb\{R\}^\{h d\_v \\times d\_\{\\text\{model\}\}\}\\).

In this work we employ \\(h = 8\\) parallel attention layers, or heads. For each of these we use \\(d\_k = d\_v = d\_\{\\text\{model\}\}/h = 64\\). Due to the reduced dimension of each head, the total computational cost is similar to that of single-head attention with full dimensionality.

$$
\(PE_{(pos,2i+1)} = cos(pos/10000^{2i/d_{model}})\)
$$

$$
\(lrate = d_{\mathrm{model}}^{-0.5} \cdot \min(step\_num^{-0.5}, step\_num \cdot warmup\_steps^{-1.5})\)\tag{3}
$$
