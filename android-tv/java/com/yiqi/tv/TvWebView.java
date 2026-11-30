package com.yiqi.tv;

import android.content.Context;
import android.util.AttributeSet;
import android.view.KeyEvent;
import android.webkit.WebView;

/**
 * TV-optimized WebView.
 *
 * Android WebView consumes DPAD/ENTER keys internally for focus navigation and
 * scrolling, which means the host activity often never sees them and the remote
 * appears dead. This subclass intercepts TV keys BEFORE WebView's own handling
 * and routes them to the JS bridge in MainActivity, giving us full control over
 * focus and button activation.
 */
public class TvWebView extends WebView {

    public TvWebView(Context context) {
        super(context);
    }

    public TvWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    public TvWebView(Context context, AttributeSet attrs, int defStyleAttr) {
        super(context, attrs, defStyleAttr);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.getAction() == KeyEvent.ACTION_DOWN) {
            final String action = MainActivity.keyActionFor(event.getKeyCode());
            if (action != null) {
                final Context context = getContext();
                if (context instanceof MainActivity) {
                    final MainActivity activity = (MainActivity) context;
                    if (activity.handleTvKey(action)) {
                        return true;
                    }
                }
            }
        }
        return super.dispatchKeyEvent(event);
    }
}
