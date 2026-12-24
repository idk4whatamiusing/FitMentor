# syntax=docker/dockerfile:1

# Build llama.cpp (llama-server only) and bake the pinned Qwen2.5-Omni GGUF
# plus its multimodal projector into /opt. Both stages use Amazon Linux 2023
# so the binary matches the Lambda runtime's glibc.
FROM public.ecr.aws/lambda/provided:al2023 AS llama-build

ARG LLAMA_COMMIT=7b923e60af99239b876f33c192b736623ab573cf
ARG LLAMA_SHA256=f9de435f3b356d0be32198a3db551c100dcf2f6a4c85afb9c0f69a986a422fc0
ARG MODEL_REPO=ggml-org/Qwen2.5-Omni-3B-GGUF
ARG MODEL_REVISION=75f1b73b657a50f5092502799457ccb4a4a1f9df
ARG MODEL_SHA256=4b0bd358c1e9ec55dd3055ef6d71c958c821533d85916a10cfa89c4552a86e29
ARG MODEL_FILE=Qwen2.5-Omni-3B-Q4_K_M.gguf
ARG MMPROJ_SHA256=4e6c816cd33f7298d07cb780c136a396631e50e62f6501660271f8c6e302e565
ARG MMPROJ_FILE=mmproj-Qwen2.5-Omni-3B-Q8_0.gguf

RUN dnf install -y \
      gcc gcc-c++ cmake make curl-minimal tar gzip shadow-utils findutils git ca-certificates \
 && dnf clean all

# Pinned source archive, verified by SHA-256 before extraction.
RUN mkdir -p /tmp/llama /opt/models \
 && curl -fsSL -o /tmp/llama.tar.gz \
      "https://github.com/ggml-org/llama.cpp/archive/${LLAMA_COMMIT}.tar.gz" \
 && echo "${LLAMA_SHA256}  /tmp/llama.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/llama.tar.gz -C /tmp/llama --strip-components=1 \
 && cmake -S /tmp/llama -B /tmp/llama-build -G "Unix Makefiles" \
      -DCMAKE_BUILD_TYPE=Release \
      -DBUILD_SHARED_LIBS=OFF \
      -DLLAMA_BUILD_TESTS=OFF \
      -DLLAMA_BUILD_EXAMPLES=OFF \
      -DLLAMA_BUILD_TOOLS=ON \
      -DLLAMA_BUILD_SERVER=ON \
      -DLLAMA_BUILD_COMMON=ON \
      -DLLAMA_BUILD_APP=OFF \
      -DLLAMA_BUILD_UI=OFF \
      -DLLAMA_USE_PREBUILT_UI=OFF \
      -DLLAMA_OPENSSL=OFF \
      -DGGML_NATIVE=OFF \
      -DGGML_AVX=ON \
      -DGGML_AVX2=ON \
      -DGGML_FMA=ON \
      -DGGML_F16C=ON \
      -DGGML_OPENMP=OFF \
      -DGGML_CCACHE=OFF \
 && cmake --build /tmp/llama-build --target llama-server -j"$(nproc)" \
 && server_bin="$(find /tmp/llama-build -type f -name llama-server -executable -print -quit)" \
 && test -n "${server_bin}" \
 && install -D -m 0755 "${server_bin}" /opt/bin/llama-server \
 && rm -rf /tmp/llama /tmp/llama-build /tmp/llama.tar.gz

# Pinned GGUF model and multimodal projector, verified by SHA-256.
RUN curl -fsSL -o "/opt/models/${MODEL_FILE}" \
      "https://huggingface.co/${MODEL_REPO}/resolve/${MODEL_REVISION}/${MODEL_FILE}?download=true" \
 && echo "${MODEL_SHA256}  /opt/models/${MODEL_FILE}" | sha256sum -c - \
 && chmod 0444 "/opt/models/${MODEL_FILE}" \
 && curl -fsSL -o "/opt/models/${MMPROJ_FILE}" \
      "https://huggingface.co/${MODEL_REPO}/resolve/${MODEL_REVISION}/${MMPROJ_FILE}?download=true" \
 && echo "${MMPROJ_SHA256}  /opt/models/${MMPROJ_FILE}" | sha256sum -c - \
 && chmod 0444 "/opt/models/${MMPROJ_FILE}"

# Build the Rust Lambda adapter on the same AL2023 userland.
FROM public.ecr.aws/lambda/provided:al2023 AS adapter-build

RUN dnf install -y \
      gcc cmake make perl ca-certificates curl-minimal \
 && dnf clean all
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
      | sh -s -- -y --profile minimal --default-toolchain stable
ENV PATH="/root/.cargo/bin:${PATH}"

WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY src ./src
RUN cargo build --release --locked --bin inference

# Lambda container image: only the adapter, llama-server and the model.
FROM public.ecr.aws/lambda/provided:al2023 AS runtime

ARG MODEL_FILE=Qwen2.5-Omni-3B-Q4_K_M.gguf
ARG MMPROJ_FILE=mmproj-Qwen2.5-Omni-3B-Q8_0.gguf
ARG INSTALL_FFMPEG=false

RUN dnf install -y libstdc++ libgcc \
 && if [ "${INSTALL_FFMPEG}" = "true" ]; then dnf install -y ffmpeg; fi \
 && dnf clean all

COPY --from=llama-build /opt/bin/llama-server /opt/bin/llama-server
COPY --from=llama-build /opt/models/${MODEL_FILE} /opt/models/${MODEL_FILE}
COPY --from=llama-build /opt/models/${MMPROJ_FILE} /opt/models/${MMPROJ_FILE}
COPY --from=adapter-build /build/target/release/inference /var/task/bootstrap

CMD ["bootstrap"]
