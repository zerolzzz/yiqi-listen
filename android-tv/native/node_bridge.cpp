#include <jni.h>
#include <cstdlib>
#include <cstring>
#include <pthread.h>
#include <unistd.h>
#include <android/log.h>

#include "node.h"

#define LOG_TAG "YiqiNode"

static int stdoutPipe[2];
static int stderrPipe[2];
static pthread_t stdoutThread;
static pthread_t stderrThread;

static void* stdoutLoop(void*) {
    char buffer[2048];
    ssize_t size;
    while ((size = read(stdoutPipe[0], buffer, sizeof(buffer) - 1)) > 0) {
        if (size > 0 && buffer[size - 1] == '\n') size -= 1;
        buffer[size] = 0;
        __android_log_write(ANDROID_LOG_INFO, LOG_TAG, buffer);
    }
    return nullptr;
}

static void* stderrLoop(void*) {
    char buffer[2048];
    ssize_t size;
    while ((size = read(stderrPipe[0], buffer, sizeof(buffer) - 1)) > 0) {
        if (size > 0 && buffer[size - 1] == '\n') size -= 1;
        buffer[size] = 0;
        __android_log_write(ANDROID_LOG_ERROR, LOG_TAG, buffer);
    }
    return nullptr;
}

static void startLogRedirect() {
    setvbuf(stdout, nullptr, _IONBF, 0);
    if (pipe(stdoutPipe) == 0) {
        dup2(stdoutPipe[1], STDOUT_FILENO);
        if (pthread_create(&stdoutThread, nullptr, stdoutLoop, nullptr) == 0) {
            pthread_detach(stdoutThread);
        }
    }
    setvbuf(stderr, nullptr, _IONBF, 0);
    if (pipe(stderrPipe) == 0) {
        dup2(stderrPipe[1], STDERR_FILENO);
        if (pthread_create(&stderrThread, nullptr, stderrLoop, nullptr) == 0) {
            pthread_detach(stderrThread);
        }
    }
}

extern "C" JNIEXPORT jint JNICALL
Java_com_yiqi_tv_NativeNodeBridge_startNode(
    JNIEnv* env,
    jobject /* this */,
    jobjectArray arguments,
    jstring modulesPath,
    jstring dataDir,
    jboolean redirectOutputToLogcat) {

    if (arguments == nullptr || env->GetArrayLength(arguments) < 1) {
        return -1;
    }

    if (modulesPath != nullptr) {
        const char* path = env->GetStringUTFChars(modulesPath, nullptr);
        if (path != nullptr) {
            setenv("NODE_PATH", path, 1);
            env->ReleaseStringUTFChars(modulesPath, path);
        }
    }

    if (dataDir != nullptr) {
        const char* path = env->GetStringUTFChars(dataDir, nullptr);
        if (path != nullptr) {
            setenv("YIQI_LAN_DATA_DIR", path, 1);
            env->ReleaseStringUTFChars(dataDir, path);
        }
    }

    setenv("YIQI_LAN_PORT", "3000", 1);
    setenv("YIQI_DISABLE_AUTO_POPULAR", "0", 1);

    jsize argc = env->GetArrayLength(arguments);
    size_t totalBytes = 0;
    for (jsize index = 0; index < argc; index += 1) {
        jstring value = static_cast<jstring>(env->GetObjectArrayElement(arguments, index));
        if (value == nullptr) {
            return -1;
        }
        const char* text = env->GetStringUTFChars(value, nullptr);
        if (text == nullptr) {
            return -1;
        }
        totalBytes += strlen(text) + 1;
        env->ReleaseStringUTFChars(value, text);
    }

    char* buffer = static_cast<char*>(calloc(totalBytes, 1));
    char** argv = static_cast<char**>(calloc(static_cast<size_t>(argc), sizeof(char*)));
    if (buffer == nullptr || argv == nullptr) {
        free(buffer);
        free(argv);
        return -1;
    }

    char* cursor = buffer;
    for (jsize index = 0; index < argc; index += 1) {
        jstring value = static_cast<jstring>(env->GetObjectArrayElement(arguments, index));
        const char* text = env->GetStringUTFChars(value, nullptr);
        if (text == nullptr) {
            free(buffer);
            free(argv);
            return -1;
        }
        strcpy(cursor, text);
        argv[index] = cursor;
        cursor += strlen(cursor) + 1;
        env->ReleaseStringUTFChars(value, text);
    }

    if (redirectOutputToLogcat) {
        startLogRedirect();
    }

    const int exitCode = node::Start(argc, argv);
    free(buffer);
    free(argv);
    return exitCode;
}
