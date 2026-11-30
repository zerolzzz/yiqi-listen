package com.yiqi.tv;

public final class NativeNodeBridge {

    static {
        System.loadLibrary("node");
        System.loadLibrary("yiqi_node_bridge");
    }

    private NativeNodeBridge() {
    }

    public static native int startNode(String[] arguments, String modulesPath, String dataDir, boolean redirectOutputToLogcat);
}
