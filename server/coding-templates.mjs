/**
 * Padrões de código preparados: soluções clássicas escritas à mão, devolvidas sem Ollama (milissegundos).
 * Só casam em pedidos CLAROS (palavra-chave específica do padrão + linguagem que tem variante); qualquer dúvida → Ollama.
 * O texto já sai no protocolo de seções ("## HEADING") que o parser e a UI entendem.
 */

const FENCE = '```';

function render(language, v) {
  const sql = language === 'sql';
  const parts = [
    `## APPROACH\n${v.approach}`,
    `## ${sql ? 'QUERY' : 'CODE'}\n${FENCE}${language}\n${v.code}\n${FENCE}`
  ];
  if (sql) parts.push(`## WHY IT WORKS\n${v.say}`, `## PERFORMANCE NOTES\n${v.perf}`);
  else parts.push(`## WHAT TO SAY\n${v.say}`, `## COMPLEXITY\n${v.complexity}`);
  parts.push(`## EDGE CASES\n${v.edge}`);
  return parts.join('\n\n');
}

const TEMPLATES = [
  {
    id: 'retry', test: q => /\bretry\b|\bretries\b|\bretrying\b/i.test(q) && !/\b(?:polly|circuit breaker|resilience pipeline)\b/i.test(q),
    by: {
      csharp: {
        approach: 'Retry only transient failures, pass the caller token (CancellationToken) to the operation and to Task.Delay, wait with exponential backoff plus jitter, and let the original exception propagate when the attempts run out.',
        code: `using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;

public static class Retry
{
    public static async Task<T> ExecuteAsync<T>(
        Func<CancellationToken, Task<T>> operation,
        int maxAttempts,
        TimeSpan initialDelay,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(operation);
        ArgumentOutOfRangeException.ThrowIfLessThan(maxAttempts, 1);

        for (int attempt = 1; ; attempt++)
        {
            cancellationToken.ThrowIfCancellationRequested();

            try
            {
                return await operation(cancellationToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException && IsTransient(ex) && attempt < maxAttempts)
            {
                // Exponential backoff (initialDelay * 2^(attempt - 1)), capped, plus up to 20% jitter.
                double backoffMs = Math.Min(initialDelay.TotalMilliseconds * Math.Pow(2, attempt - 1), 30_000);
                double waitMs = backoffMs * (1 + Random.Shared.NextDouble() * 0.2);
                await Task.Delay(TimeSpan.FromMilliseconds(waitMs), cancellationToken);
            }
        }
    }

    private static bool IsTransient(Exception ex) => ex is TimeoutException or IOException;
}`,
        say: 'I retry only failures I classify as transient, so a validation error fails immediately instead of being hidden. The token goes into the operation and into the delay, and cancellation is never retried. The wait doubles on each attempt with a little jitter so many clients do not retry in sync. On the last attempt the exception filter no longer matches, so the original exception propagates. The caller must pass an idempotent operation.',
        complexity: 'Time O(n) in the number of attempts (wall-clock time grows with the backoff, capped at 30 s per wait); space O(1).',
        edge: 'maxAttempts below 1 throws; cancellation is rethrown immediately, also during the delay; non-transient exceptions fail on the first attempt; the last failure keeps its original type and stack trace.'
      }
    }
  },
  {
    id: 'idisposable', test: /\bidisposable\b|\bdispose pattern\b|\bimplement dispose\b/i,
    by: {
      csharp: {
        approach: 'Implement the dispose pattern: a public Dispose that calls Dispose(true) and suppresses finalization, a protected virtual Dispose(bool) that is idempotent, and a finalizer only because the class owns an unmanaged handle.',
        code: `public class NativeResource : IDisposable
{
    private IntPtr _handle;          // unmanaged resource
    private Stream? _stream;         // managed resource that is also disposable
    private bool _disposed;

    public NativeResource(IntPtr handle, Stream stream)
    {
        _handle = handle;
        _stream = stream;
    }

    public void Dispose()
    {
        Dispose(disposing: true);
        GC.SuppressFinalize(this);
    }

    protected virtual void Dispose(bool disposing)
    {
        if (_disposed) return;

        if (disposing)
        {
            _stream?.Dispose();      // only touch managed objects here
            _stream = null;
        }

        _handle = IntPtr.Zero;       // release the unmanaged resource in both paths
        _disposed = true;
    }

    ~NativeResource() => Dispose(disposing: false);

    public void Use()
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        // work with _handle and _stream here
    }
}`,
        say: 'Dispose releases resources deterministically, and the finalizer is only a safety net if the caller forgets. The public Dispose calls Dispose(true) and then GC.SuppressFinalize so the object skips the finalizer queue. Inside, managed objects are touched only when disposing is true, because during finalization they may already be gone. A flag makes it safe to call Dispose twice. If the class owns no unmanaged resource, I would drop the finalizer and use a simple Dispose, and callers should use a using statement.',
        complexity: 'Time O(1) for Dispose (plus the cost of the resources released); space O(1).',
        edge: 'Dispose called twice; use after dispose (ObjectDisposedException); exceptions inside Dispose; derived classes that add resources; async cleanup (use IAsyncDisposable).'
      }
    }
  },
  {
    id: 'strategy_pattern', test: /\bstrategy (?:pattern|design)\b/i,
    by: {
      csharp: {
        approach: 'Put each interchangeable algorithm behind one interface and let the caller (the context) receive the strategy, so adding a rule never changes existing code. Example: discount rules.',
        code: `public interface IDiscountStrategy
{
    decimal Apply(decimal amount);
}

public sealed class NoDiscount : IDiscountStrategy
{
    public decimal Apply(decimal amount) => amount;
}

public sealed class PercentageDiscount : IDiscountStrategy
{
    private readonly decimal _percent;

    public PercentageDiscount(decimal percent)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(percent);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(percent, 100m);
        _percent = percent;
    }

    public decimal Apply(decimal amount) => amount - amount * _percent / 100m;
}

public sealed class FixedDiscount : IDiscountStrategy
{
    private readonly decimal _value;

    public FixedDiscount(decimal value) => _value = value;

    public decimal Apply(decimal amount) => Math.Max(0m, amount - _value);
}

public sealed class Checkout
{
    private readonly IDiscountStrategy _discount;

    public Checkout(IDiscountStrategy discount) => _discount = discount;

    public decimal Total(decimal amount) => _discount.Apply(amount);
}`,
        say: 'Strategy lets me swap an algorithm without touching the code that uses it. Each discount rule implements the same interface, and Checkout only depends on the interface, so adding a new rule is a new class, not an edit to an if/else chain. That follows the Open/Closed principle, and the strategy is injected so I can test each rule on its own. If a rule is a one-liner, a Func<decimal, decimal> can be enough.',
        complexity: 'Each Apply is O(1); adding a rule adds a class but does not change the existing ones.',
        edge: 'Invalid percentages; negative totals; choosing the strategy at runtime (a factory or DI registration); stateless strategies can be shared safely.'
      }
    }
  },
  {
    id: 'race_condition', test: q => /\brace conditions?\b/i.test(q) || (/\bthread[- ]?safe\b/i.test(q) && /\b(?:counter|increment)\b/i.test(q)),
    by: {
      csharp: {
        approach: 'count++ is read, add, write: two threads can read the same value and lose an update. Make the update atomic with Interlocked for a single value, or a lock when several fields must change together.',
        code: `public class Counter
{
    private int _count;

    // Broken: two threads can read the same value and one update is lost.
    public void UnsafeIncrement() => _count++;

    // Atomic for a single integer, no lock needed.
    public int Increment() => Interlocked.Increment(ref _count);

    public int Value => Volatile.Read(ref _count);
}

public class Account
{
    private readonly object _gate = new();
    private decimal _balance;

    // Several fields or a check-then-act sequence need one lock around the whole operation.
    public bool TryWithdraw(decimal amount)
    {
        lock (_gate)
        {
            if (_balance < amount) return false;
            _balance -= amount;
            return true;
        }
    }

    public void Deposit(decimal amount)
    {
        lock (_gate) { _balance += amount; }
    }
}`,
        say: 'A race condition happens when the result depends on thread timing. count++ looks like one step, but it reads, adds and writes back, so two threads can overwrite each other. For one number I use Interlocked, which is atomic and lock free. When I need check-then-act, like withdrawing only if there is enough balance, I wrap the whole sequence in one lock on a private object. I never lock on this, and I never await inside a lock.',
        complexity: 'Interlocked is O(1) without blocking; lock is O(1) but serializes the threads that compete for it.',
        edge: 'Check-then-act without a lock; locking on this or a public object; awaiting inside a lock; reading a shared value without Volatile or a lock; deadlocks when taking two locks in different orders.'
      }
    }
  },
  {
    id: 'rate_limiter', test: /\brate[- ]?limit(?:er|ing)?\b|\btoken bucket\b/i,
    by: {
      csharp: {
        approach: 'Token bucket: the bucket refills at a fixed rate up to a capacity, and every request takes one token or is rejected. One lock keeps refill and take atomic.',
        code: `public sealed class TokenBucketRateLimiter
{
    private readonly object _gate = new();
    private readonly double _capacity;
    private readonly double _tokensPerSecond;
    private double _tokens;
    private long _lastTicks;

    public TokenBucketRateLimiter(int capacity, double tokensPerSecond)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(capacity, 1);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(tokensPerSecond);
        _capacity = capacity;
        _tokensPerSecond = tokensPerSecond;
        _tokens = capacity;
        _lastTicks = Stopwatch.GetTimestamp();
    }

    public bool TryAcquire()
    {
        lock (_gate)
        {
            long now = Stopwatch.GetTimestamp();
            double elapsedSeconds = (now - _lastTicks) / (double)Stopwatch.Frequency;
            _lastTicks = now;

            _tokens = Math.Min(_capacity, _tokens + elapsedSeconds * _tokensPerSecond);

            if (_tokens < 1) return false;
            _tokens -= 1;
            return true;
        }
    }
}`,
        say: 'I use a token bucket because it allows short bursts but enforces an average rate. Tokens refill according to the elapsed time, capped at the capacity, and each request consumes one token or is rejected. Refill and consume happen under a lock so concurrent callers cannot spend the same token. In a real API I would use the built-in System.Threading.RateLimiting, and for several servers I would keep the counters in Redis.',
        complexity: 'Time O(1) per request; space O(1) per limiter (O(k) if there is one limiter per client key).',
        edge: 'Burst at startup (bucket starts full); clock precision; one limiter per user or IP; rejecting versus queueing requests; distributed deployments need a shared store.'
      }
    }
  },
  {
    id: 'lru_cache', test: q => /\blru\b|\bleast recently used\b/i.test(q) && !/\bthread[- ]?safe\b|\bconcurrent\b/i.test(q),
    by: {
      csharp: {
        approach: 'A dictionary gives O(1) lookup and a linked list keeps the usage order: most recent at the front, eviction from the back. Each dictionary entry points to its list node.',
        code: `public class LruCache<TKey, TValue> where TKey : notnull
{
    private readonly int _capacity;
    private readonly Dictionary<TKey, LinkedListNode<(TKey Key, TValue Value)>> _map = new();
    private readonly LinkedList<(TKey Key, TValue Value)> _order = new();

    public LruCache(int capacity)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(capacity, 1);
        _capacity = capacity;
    }

    public bool TryGet(TKey key, out TValue? value)
    {
        if (_map.TryGetValue(key, out var node))
        {
            _order.Remove(node);
            _order.AddFirst(node);       // mark as most recently used
            value = node.Value.Value;
            return true;
        }

        value = default;
        return false;
    }

    public void Put(TKey key, TValue value)
    {
        if (_map.TryGetValue(key, out var existing))
        {
            _order.Remove(existing);
            _map.Remove(key);
        }
        else if (_map.Count == _capacity)
        {
            var last = _order.Last!;
            _order.RemoveLast();
            _map.Remove(last.Value.Key); // evict the least recently used
        }

        _map[key] = _order.AddFirst((key, value));
    }
}`,
        say: 'I combine a dictionary and a doubly linked list. The dictionary finds an entry in constant time, and the list orders the entries by recent use, so reading or writing moves a node to the front and the least recently used one is always at the back. When the cache is full, I remove the last node and its dictionary entry. Everything is O(1). This version is not thread safe, so I would add a lock, or use MemoryCache if I do not need a custom policy.',
        complexity: 'Get and Put are O(1); space O(capacity).',
        edge: 'Capacity of one; updating an existing key (no eviction); missing key; a stored value that is null or default; thread safety needs a lock.'
      }
    }
  },
  {
    id: 'singleton', test: /\bsingletons?\b/i,
    by: {
      csharp: {
        approach: 'Use Lazy<T>: it is thread safe by default, creates the instance only when first used, and needs no manual locking. Mention that DI singleton lifetime is usually better than a static instance.',
        code: `public sealed class AppSettings
{
    private static readonly Lazy<AppSettings> _instance =
        new(() => new AppSettings(), LazyThreadSafetyMode.ExecutionAndPublication);

    public static AppSettings Instance => _instance.Value;

    private AppSettings()
    {
        // load configuration once
    }

    public string Environment { get; } = "Production";
}`,
        say: 'A singleton guarantees one instance. I use Lazy<T> with a private constructor and a sealed class, which gives lazy and thread-safe creation without double-checked locking. In real applications I prefer registering the service as a singleton in dependency injection instead of a static Instance, because a static singleton is global state and is harder to test.',
        complexity: 'Access is O(1) after the one-time creation; space O(1).',
        edge: 'Two threads creating at the same time (handled by Lazy); constructor that throws; hidden global state in tests; singletons holding mutable state need their own synchronization.'
      }
    }
  },
  {
    id: 'observer_pattern', test: /\bobserver (?:pattern|design)\b|\bpublish[- ]subscribe\b|\bevent publisher\b/i,
    by: {
      csharp: {
        approach: 'In C# the observer pattern is built in: the publisher exposes an event, subscribers attach handlers, and raising the event notifies all of them without the publisher knowing who they are.',
        code: `public sealed class PriceChangedEventArgs : EventArgs
{
    public string Symbol { get; }
    public decimal Price { get; }

    public PriceChangedEventArgs(string symbol, decimal price)
    {
        Symbol = symbol;
        Price = price;
    }
}

public class PricePublisher
{
    public event EventHandler<PriceChangedEventArgs>? PriceChanged;

    public void Publish(string symbol, decimal price)
    {
        PriceChanged?.Invoke(this, new PriceChangedEventArgs(symbol, price));
    }
}

public class PriceLogger
{
    public void Subscribe(PricePublisher publisher) => publisher.PriceChanged += OnPriceChanged;

    public void Unsubscribe(PricePublisher publisher) => publisher.PriceChanged -= OnPriceChanged;

    private void OnPriceChanged(object? sender, PriceChangedEventArgs e) =>
        Console.WriteLine(e.Symbol + " is now " + e.Price);
}`,
        say: 'The publisher raises an event and does not know who is listening, so subscribers can be added or removed without changing it. I use EventHandler<T> with an EventArgs subclass, which is the standard .NET shape, and the null-conditional Invoke is a safe way to raise it. The important risk is memory leaks: a subscriber stays alive as long as the publisher holds its handler, so it must unsubscribe, or the publisher should be short lived.',
        complexity: 'Publishing is O(s) where s is the number of subscribers; space O(s).',
        edge: 'No subscribers (null event); a handler that throws and stops the others; forgetting to unsubscribe (leak); handlers that run on the publisher thread; async handlers (async void problems).'
      }
    }
  },
  {
    id: 'palindrome', test: q => /\bpalindrom/i.test(q) && !/\b(?:linked list|tree|stack|queue|substring|longest|partition|permutation)\b/i.test(q),
    by: {
      csharp: {
        approach: 'Two pointers from both ends, skipping non-alphanumeric characters and comparing case-insensitively.',
        code: `public static bool IsPalindrome(string? text)
{
    if (text is null) return false;

    int left = 0;
    int right = text.Length - 1;

    while (left < right)
    {
        while (left < right && !char.IsLetterOrDigit(text[left])) left++;
        while (left < right && !char.IsLetterOrDigit(text[right])) right--;

        if (char.ToLowerInvariant(text[left]) != char.ToLowerInvariant(text[right]))
            return false;

        left++;
        right--;
    }

    return true;
}`,
        say: 'I put one pointer at each end and move them toward the middle, skipping punctuation and spaces. If any pair of characters differs, ignoring case, it is not a palindrome. This avoids allocating a reversed copy of the string.',
        complexity: 'Time O(n), space O(1).',
        edge: 'Null input (I return false), empty string or a single character (true), punctuation and mixed case ("A man, a plan, a canal: Panama").'
      },
      typescript: {
        approach: 'Two pointers from both ends, skipping non-alphanumeric characters and comparing case-insensitively.',
        code: `function isPalindrome(text: string): boolean {
  const isAlphanumeric = (c: string): boolean => /[a-z0-9]/i.test(c);
  let left = 0;
  let right = text.length - 1;

  while (left < right) {
    while (left < right && !isAlphanumeric(text[left])) left++;
    while (left < right && !isAlphanumeric(text[right])) right--;

    if (text[left].toLowerCase() !== text[right].toLowerCase()) return false;

    left++;
    right--;
  }

  return true;
}`,
        say: 'I walk two pointers toward the middle, skipping anything that is not a letter or digit, and compare each pair ignoring case. No reversed copy of the string is needed.',
        complexity: 'Time O(n), space O(1).',
        edge: 'Empty string or a single character (true), punctuation and mixed case, non-ASCII letters (the regex only covers a-z and digits).'
      },
      javascript: {
        approach: 'Two pointers from both ends, skipping non-alphanumeric characters and comparing case-insensitively.',
        code: `function isPalindrome(text) {
  const isAlphanumeric = c => /[a-z0-9]/i.test(c);
  let left = 0;
  let right = text.length - 1;

  while (left < right) {
    while (left < right && !isAlphanumeric(text[left])) left++;
    while (left < right && !isAlphanumeric(text[right])) right--;

    if (text[left].toLowerCase() !== text[right].toLowerCase()) return false;

    left++;
    right--;
  }

  return true;
}`,
        say: 'I walk two pointers toward the middle, skipping anything that is not a letter or digit, and compare each pair ignoring case. No reversed copy of the string is needed.',
        complexity: 'Time O(n), space O(1).',
        edge: 'Empty string or a single character (true), punctuation and mixed case, non-string input.'
      }
    }
  },
  {
    id: 'find_duplicates', test: q => /\bduplicat/i.test(q) && /\b(?:array|list|numbers?|elements?|integers?|collection|items)\b/i.test(q) && !/\b(?:sql|table|rows?|records?|remove|delete|in[- ]place|sorted|within|nearby|without)\b/i.test(q),
    by: {
      csharp: {
        approach: 'One pass with a HashSet of values already seen; a second set collects each duplicate once.',
        code: `public static List<int> FindDuplicates(IEnumerable<int> numbers)
{
    var seen = new HashSet<int>();
    var duplicates = new HashSet<int>();

    foreach (var number in numbers)
    {
        if (!seen.Add(number))
            duplicates.Add(number);
    }

    return new List<int>(duplicates);
}`,
        say: 'I scan the numbers once. HashSet.Add returns false when the value is already there, so that is my duplicate signal. I keep duplicates in a second set so each one is reported only once.',
        complexity: 'Time O(n), space O(n).',
        edge: 'Empty input (empty result), no duplicates, a value repeated many times (reported once), null input (I would validate it or throw ArgumentNullException).'
      },
      typescript: {
        approach: 'One pass with a Set of values already seen; a second Set collects each duplicate once.',
        code: `function findDuplicates(numbers: readonly number[]): number[] {
  const seen = new Set<number>();
  const duplicates = new Set<number>();

  for (const n of numbers) {
    if (seen.has(n)) duplicates.add(n);
    else seen.add(n);
  }

  return [...duplicates];
}`,
        say: 'I scan the array once, remembering what I have seen in a Set. When a value is already in it, I add it to a second Set so each duplicate is reported only once.',
        complexity: 'Time O(n), space O(n).',
        edge: 'Empty array, no duplicates, a value repeated many times (reported once), NaN (Set treats NaN as equal to itself).'
      },
      javascript: {
        approach: 'One pass with a Set of values already seen; a second Set collects each duplicate once.',
        code: `function findDuplicates(numbers) {
  const seen = new Set();
  const duplicates = new Set();

  for (const n of numbers) {
    if (seen.has(n)) duplicates.add(n);
    else seen.add(n);
  }

  return [...duplicates];
}`,
        say: 'I scan the array once, remembering what I have seen in a Set. When a value is already in it, I add it to a second Set so each duplicate is reported only once.',
        complexity: 'Time O(n), space O(n).',
        edge: 'Empty array, no duplicates, a value repeated many times (reported once).'
      }
    }
  },
  {
    id: 'frequency_counter', test: /\b(?:frequenc\w*|occurrences?|word count|character count|count (?:how many times|the number of times))\b/i,
    by: {
      csharp: {
        approach: 'Walk the items once and keep a running count per item in a Dictionary.',
        code: `public static Dictionary<T, int> CountOccurrences<T>(IEnumerable<T> items) where T : notnull
{
    var counts = new Dictionary<T, int>();

    foreach (var item in items)
    {
        counts[item] = counts.GetValueOrDefault(item) + 1;
    }

    return counts;
}`,
        say: 'I use a dictionary from item to count. For every item I read the current count, defaulting to zero, and add one. It is a single pass, and it works for characters, words or numbers.',
        complexity: 'Time O(n), space O(k) where k is the number of distinct items.',
        edge: 'Empty input, case sensitivity for strings (pass StringComparer.OrdinalIgnoreCase to the dictionary if needed), null items for reference types.'
      },
      typescript: {
        approach: 'Walk the items once and keep a running count per item in a Map.',
        code: `function countOccurrences<T>(items: Iterable<T>): Map<T, number> {
  const counts = new Map<T, number>();

  for (const item of items) {
    counts.set(item, (counts.get(item) ?? 0) + 1);
  }

  return counts;
}`,
        say: 'I use a Map from item to count. For every item I read the current count, defaulting to zero, and add one. One pass, and it works for characters, words or numbers.',
        complexity: 'Time O(n), space O(k) where k is the number of distinct items.',
        edge: 'Empty input, case sensitivity for strings (normalize with toLowerCase first if needed), objects as keys (compared by reference).'
      }
    }
  },
  {
    id: 'two_sum', test: /\btwo[- ]?sum\b|\btwo numbers\b.*\b(?:add|sum)\b|\bpair\b.*\b(?:sum|add)\b.*\btarget\b/i,
    by: {
      csharp: {
        approach: 'Single pass with a dictionary from value to index; for each number, check whether its complement was already seen.',
        code: `public static int[]? TwoSum(int[] numbers, int target)
{
    var indexByValue = new Dictionary<int, int>();

    for (int i = 0; i < numbers.Length; i++)
    {
        int complement = target - numbers[i];

        if (indexByValue.TryGetValue(complement, out int j))
            return new[] { j, i };

        indexByValue[numbers[i]] = i;
    }

    return null;
}`,
        say: 'For each number I compute the complement I need. If I have already seen it, I return both indexes. Otherwise I remember this number and its index. That gives me one pass instead of two nested loops.',
        complexity: 'Time O(n), space O(n). The brute-force version is O(n²) time and O(1) space.',
        edge: 'No valid pair (I return null), duplicate values such as [3, 3] with target 6, negative numbers, using the same element twice (prevented because I look up before inserting).'
      },
      typescript: {
        approach: 'Single pass with a Map from value to index; for each number, check whether its complement was already seen.',
        code: `function twoSum(numbers: readonly number[], target: number): [number, number] | null {
  const indexByValue = new Map<number, number>();

  for (let i = 0; i < numbers.length; i++) {
    const j = indexByValue.get(target - numbers[i]);
    if (j !== undefined) return [j, i];
    indexByValue.set(numbers[i], i);
  }

  return null;
}`,
        say: 'For each number I look up the complement I need in a Map. If it is there, I return both indexes; otherwise I store this number and its index. One pass instead of two nested loops.',
        complexity: 'Time O(n), space O(n). The brute-force version is O(n²) time and O(1) space.',
        edge: 'No valid pair (null), duplicate values such as [3, 3] with target 6, negative numbers, using the same element twice (prevented because I look up before inserting).'
      }
    }
  },
  {
    id: 'binary_search', test: q => /\bbinary search\b/i.test(q) && !/\b(?:tree|rotated|2d|matrix)\b/i.test(q),
    by: {
      csharp: {
        approach: 'Keep a [low, high] window over the sorted array and halve it each step by comparing the middle element with the target.',
        code: `public static int BinarySearch(int[] sorted, int target)
{
    int low = 0;
    int high = sorted.Length - 1;

    while (low <= high)
    {
        int mid = low + (high - low) / 2;

        if (sorted[mid] == target) return mid;

        if (sorted[mid] < target) low = mid + 1;
        else high = mid - 1;
    }

    return -1;
}`,
        say: 'The array must be sorted. I compare the middle element with the target and discard the half that cannot contain it, until I find it or the window is empty. I compute the middle as low plus half the distance to avoid integer overflow.',
        complexity: 'Time O(log n), space O(1).',
        edge: 'Empty array, target smaller or larger than every element, duplicates (this returns any matching index), unsorted input (undefined result).'
      },
      typescript: {
        approach: 'Keep a [low, high] window over the sorted array and halve it each step by comparing the middle element with the target.',
        code: `function binarySearch(sorted: readonly number[], target: number): number {
  let low = 0;
  let high = sorted.length - 1;

  while (low <= high) {
    const mid = low + Math.floor((high - low) / 2);

    if (sorted[mid] === target) return mid;

    if (sorted[mid] < target) low = mid + 1;
    else high = mid - 1;
  }

  return -1;
}`,
        say: 'The array must be sorted. I compare the middle element with the target and discard the half that cannot contain it, until I find it or the window is empty.',
        complexity: 'Time O(log n), space O(1).',
        edge: 'Empty array, target smaller or larger than every element, duplicates (returns any matching index), unsorted input (undefined result).'
      }
    }
  },
  {
    id: 'merge_sort', test: /\bmerge ?sort\b/i,
    by: {
      csharp: {
        approach: 'Divide and conquer: split the array in half, sort each half recursively, then merge the two sorted halves.',
        code: `public static int[] MergeSort(int[] items)
{
    if (items.Length <= 1) return items;

    int mid = items.Length / 2;
    var left = MergeSort(items[..mid]);
    var right = MergeSort(items[mid..]);

    return Merge(left, right);
}

private static int[] Merge(int[] left, int[] right)
{
    var result = new int[left.Length + right.Length];
    int i = 0, j = 0, k = 0;

    while (i < left.Length && j < right.Length)
        result[k++] = left[i] <= right[j] ? left[i++] : right[j++];

    while (i < left.Length) result[k++] = left[i++];
    while (j < right.Length) result[k++] = right[j++];

    return result;
}`,
        say: 'I split the array in half until each piece has at most one element, then merge pairs of sorted pieces by always taking the smaller front element. Using <= when merging keeps the sort stable.',
        complexity: 'Time O(n log n) in every case, space O(n).',
        edge: 'Empty or single-element array, duplicates (stable), already sorted input, very large arrays (the array copies cost memory).'
      }
    }
  },
  {
    id: 'valid_parentheses', test: /\b(?:valid|balanced|matching) (?:parenthes[ie]s|brackets)\b|\bparentheses\b.*\bvalid\b/i,
    by: {
      csharp: {
        approach: 'Use a stack: push every opening bracket; on a closing bracket the top of the stack must be its matching opener.',
        code: `public static bool IsBalanced(string text)
{
    var closingToOpening = new Dictionary<char, char> { [')'] = '(', [']'] = '[', ['}'] = '{' };
    var stack = new Stack<char>();

    foreach (var c in text)
    {
        if (c is '(' or '[' or '{')
            stack.Push(c);
        else if (closingToOpening.TryGetValue(c, out var opening))
        {
            if (stack.Count == 0 || stack.Pop() != opening)
                return false;
        }
    }

    return stack.Count == 0;
}`,
        say: 'I push each opening bracket on a stack. For a closing bracket, the most recent opener has to be its match, otherwise the text is invalid. At the end the stack must be empty, or some bracket was never closed.',
        complexity: 'Time O(n), space O(n) in the worst case.',
        edge: 'Empty string (balanced), only closing brackets (stack empty, false), unclosed openers (stack not empty), other characters (ignored).'
      },
      typescript: {
        approach: 'Use a stack: push every opening bracket; on a closing bracket the top of the stack must be its matching opener.',
        code: `function isBalanced(text: string): boolean {
  const closingToOpening: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  const stack: string[] = [];

  for (const c of text) {
    if (c === '(' || c === '[' || c === '{') {
      stack.push(c);
    } else if (c in closingToOpening) {
      if (stack.pop() !== closingToOpening[c]) return false;
    }
  }

  return stack.length === 0;
}`,
        say: 'I push each opening bracket on a stack. For a closing bracket, the most recent opener has to be its match, otherwise the text is invalid. At the end the stack must be empty.',
        complexity: 'Time O(n), space O(n) in the worst case.',
        edge: 'Empty string (balanced), only closing brackets (pop returns undefined, false), unclosed openers (stack not empty), other characters (ignored).'
      }
    }
  },
  {
    id: 'async_parallel_calls', test: q => /\bparallel\b|\bconcurrently\b|\bat the same time\b/i.test(q) && /\b(?:apis?|urls?|http|requests?|calls?|endpoints?|services)\b/i.test(q),
    by: {
      csharp: {
        approach: 'Start all calls without awaiting them one by one, then await them together with Task.WhenAll.',
        code: `public static async Task<string[]> GetAllAsync(
    HttpClient client, IEnumerable<string> urls, CancellationToken cancellationToken = default)
{
    var tasks = urls.Select(url => client.GetStringAsync(url, cancellationToken));

    return await Task.WhenAll(tasks);
}`,
        say: 'Each call starts immediately and Task.WhenAll waits for all of them, so the total time is roughly the slowest call, not the sum. I pass the cancellation token down so the whole batch can be cancelled.',
        complexity: 'Time is about the slowest call; O(n) tasks in memory.',
        edge: 'One call fails (WhenAll throws; only the first exception is rethrown, the others stay on the task), too many simultaneous calls (limit with SemaphoreSlim or Parallel.ForEachAsync), timeouts, results keep the input order.'
      }
    }
  },
  {
    id: 'cancellation_token', test: /\bcancellation ?tokens?\b/i,
    by: {
      csharp: {
        approach: 'Accept a CancellationToken in the async method, check it between units of work, and pass it to every awaited call.',
        code: `public async Task<List<string>> ProcessAsync(IEnumerable<string> items, CancellationToken cancellationToken)
{
    var results = new List<string>();

    foreach (var item in items)
    {
        cancellationToken.ThrowIfCancellationRequested();
        results.Add(await ProcessItemAsync(item, cancellationToken));
    }

    return results;
}

private static async Task<string> ProcessItemAsync(string item, CancellationToken cancellationToken)
{
    await Task.Delay(100, cancellationToken); // stands in for real I/O
    return item.ToUpperInvariant();
}`,
        say: 'The caller owns a CancellationTokenSource and passes its token down. I check the token between items and pass it to every awaited call, so cancellation is cooperative and stops quickly with an OperationCanceledException.',
        complexity: 'Time O(n) for n items; cancellation adds no cost beyond the checks.',
        edge: 'Cancellation in the middle of the loop (partial results are discarded), catching OperationCanceledException at the boundary, a token that is never cancelled (CancellationToken.None), linked tokens for timeouts.'
      }
    }
  },
  {
    id: 'producer_consumer', test: /\bproducer[- ]consumer\b/i,
    by: {
      csharp: {
        approach: 'Use a bounded System.Threading.Channels channel: the producer writes, the consumer reads, and the bound gives backpressure.',
        code: `using System.Threading.Channels;

using var cts = new CancellationTokenSource();
var token = cts.Token;
var channel = Channel.CreateBounded<int>(capacity: 100);

async Task ProduceAsync(ChannelWriter<int> writer)
{
    for (int i = 0; i < 1000; i++)
        await writer.WriteAsync(i, token);   // waits when the channel is full

    writer.Complete();
}

async Task ConsumeAsync(ChannelReader<int> reader)
{
    await foreach (var item in reader.ReadAllAsync(token))
        Console.WriteLine(item);
}

await Task.WhenAll(ProduceAsync(channel.Writer), ConsumeAsync(channel.Reader));`,
        say: 'A bounded channel is a thread-safe queue. The producer awaits when it is full, so memory stays bounded, and the consumer awaits when it is empty. Completing the writer ends the consumer loop cleanly. Several consumers can read from the same channel.',
        complexity: 'O(1) per item; memory bounded by the channel capacity.',
        edge: 'Producer faster than consumer (backpressure through the bound), exceptions in either side (complete the writer with the exception), cancellation, multiple producers (complete only after all finish).'
      }
    }
  },
  {
    id: 'thread_safe_cache', test: q => /\bthread[- ]?safe\b/i.test(q) && /\bcache\b/i.test(q) || /\bconcurrent cache\b/i.test(q),
    by: {
      csharp: {
        approach: 'Wrap a ConcurrentDictionary of Lazy values so each key is computed at most once, even under concurrent access.',
        code: `using System.Collections.Concurrent;

public class SimpleCache<TKey, TValue> where TKey : notnull
{
    private readonly ConcurrentDictionary<TKey, Lazy<TValue>> _items = new();

    public TValue GetOrAdd(TKey key, Func<TKey, TValue> factory) =>
        _items.GetOrAdd(key, k => new Lazy<TValue>(() => factory(k))).Value;

    public bool Remove(TKey key) => _items.TryRemove(key, out _);
}`,
        say: 'ConcurrentDictionary makes the reads and writes thread-safe without me writing locks. GetOrAdd can run the factory more than once under a race, so I store a Lazy and read its Value: the factory runs once per key.',
        complexity: 'Average O(1) per lookup, O(n) memory.',
        edge: 'No expiration or size limit (add an eviction policy or use MemoryCache for production), a factory that throws (Lazy caches the exception, so remove the key on failure), null values.'
      }
    }
  },
  {
    id: 'reverse_linked_list', test: /\brevers\w*\b.*\blinked list\b|\blinked list\b.*\brevers\w*\b/i,
    by: {
      csharp: {
        approach: 'Walk through the list once and reverse each Next pointer, saving the next node before changing the link.',
        code: `public sealed class ListNode
{
    public int Value { get; }
    public ListNode? Next { get; set; }

    public ListNode(int value, ListNode? next = null)
    {
        Value = value;
        Next = next;
    }
}

public static class LinkedListAlgorithms
{
    public static ListNode? Reverse(ListNode? head)
    {
        ListNode? previous = null;
        ListNode? current = head;

        while (current is not null)
        {
            ListNode? next = current.Next;
            current.Next = previous;
            previous = current;
            current = next;
        }

        return previous;
    }
}`,
        say: 'I keep three references: previous, current and next. I save next before changing the current link, point the current node backwards, and then advance both pointers. At the end, previous is the new head. This avoids allocating another list.',
        complexity: 'Time O(n), because each node is visited once. Extra space O(1).',
        edge: 'A null head returns null; one node returns itself; the original head becomes the tail. I would clarify whether a cyclic list is possible, because this implementation assumes a normal acyclic list.'
      }
    }
  },
  {
    id: 'aspnet_core_endpoint', test: q => /\basp\.?net core\b.*\bendpoint\b|\bendpoint\b.*\basp\.?net core\b|\b(?:create|implement|write|develop)\b.*\bcustomer endpoint\b/i.test(q),
    by: {
      csharp: {
        external: true,
        approach: 'Keep the controller thin: validate the request, delegate the use case to an injected service, return HTTP semantics explicitly, and propagate cancellation.',
        code: `using Microsoft.AspNetCore.Mvc;

public sealed record CreateCustomerRequest(string Name, string Email);
public sealed record CustomerDto(Guid Id, string Name, string Email);

public interface ICustomerService
{
    Task<CustomerDto?> GetAsync(Guid id, CancellationToken cancellationToken);
    Task<CustomerDto> CreateAsync(CreateCustomerRequest request, CancellationToken cancellationToken);
}

[ApiController]
[Route("api/v1/customers")]
public sealed class CustomersController : ControllerBase
{
    private readonly ICustomerService _service;

    public CustomersController(ICustomerService service) => _service = service;

    [HttpGet("{id:guid}")]
    public async Task<ActionResult<CustomerDto>> GetById(
        Guid id,
        CancellationToken cancellationToken)
    {
        CustomerDto? customer = await _service.GetAsync(id, cancellationToken);
        return customer is null ? NotFound() : Ok(customer);
    }

    [HttpPost]
    public async Task<ActionResult<CustomerDto>> Create(
        CreateCustomerRequest request,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(request.Name) || string.IsNullOrWhiteSpace(request.Email))
            return BadRequest("Name and email are required.");

        CustomerDto created = await _service.CreateAsync(request, cancellationToken);
        return CreatedAtAction(nameof(GetById), new { id = created.Id }, created);
    }
}`,
        say: 'I keep the controller focused on HTTP concerns and inject a service for the business use case. The GET returns 404 when the customer is missing. The POST validates the required input and returns 201 with a Location header. I also propagate the cancellation token to the service; in production I would add the appropriate authorization and consistent Problem Details handling.',
        complexity: 'The controller work is O(1); the real cost depends on the service and data access operations.',
        edge: 'Invalid input, duplicate email rules, missing customer, cancellation, authorization, and mapping domain failures to consistent HTTP errors.'
      }
    }
  },
  {
    id: 'aspnet_jwt_auth', test: q => /\b(?:jwt|bearer)\b.*\b(?:asp\.?net|program\.cs|addjwtbearer|authorize|authentication)\b|\baddjwtbearer\b|\bauthorize attribute\b/i.test(q),
    by: {
      csharp: {
        external: true,
        approach: 'Register JWT bearer authentication, validate every important token property, add a claim-based policy, and place authentication before authorization in the HTTP pipeline.',
        code: `using System.Text;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.IdentityModel.Tokens;

var builder = WebApplication.CreateBuilder(args);

string issuer = builder.Configuration["Jwt:Issuer"]
    ?? throw new InvalidOperationException("JWT issuer is missing.");
string audience = builder.Configuration["Jwt:Audience"]
    ?? throw new InvalidOperationException("JWT audience is missing.");
string signingKey = builder.Configuration["Jwt:SigningKey"]
    ?? throw new InvalidOperationException("JWT signing key is missing.");

builder.Services
    .AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(options =>
    {
        options.TokenValidationParameters = new TokenValidationParameters
        {
            ValidateIssuer = true,
            ValidIssuer = issuer,
            ValidateAudience = true,
            ValidAudience = audience,
            ValidateIssuerSigningKey = true,
            IssuerSigningKey = new SymmetricSecurityKey(
                Encoding.UTF8.GetBytes(signingKey)),
            ValidateLifetime = true,
            ClockSkew = TimeSpan.FromMinutes(1)
        };
    });

builder.Services.AddAuthorization(options =>
{
    options.AddPolicy("CanReadReports", policy =>
        policy.RequireClaim("scope", "reports.read"));
});
builder.Services.AddControllers();

var app = builder.Build();
app.UseHttpsRedirection();
app.UseAuthentication();
app.UseAuthorization();
app.MapControllers();
app.Run();

[ApiController]
[Route("api/reports")]
[Authorize(Policy = "CanReadReports")]
public sealed class ReportsController : ControllerBase
{
    [HttpGet]
    public IActionResult Get() => Ok(new { status = "authorized" });
}`,
        say: 'I register JWT bearer as the authentication scheme and validate the signature, issuer, audience and lifetime. The client sends the access token in the Authorization Bearer header. Authentication builds the user principal from trusted claims, and the named policy decides whether that user can access the controller. UseAuthentication must run before UseAuthorization. In production I would keep keys in secure configuration and usually rely on an OpenID Connect provider with asymmetric signing keys.',
        complexity: 'Token validation and the policy check are O(1) relative to application data; cryptographic verification has a small fixed cost per request.',
        edge: 'Expired token returns 401; a valid token without the required claim returns 403; wrong issuer, audience or signature returns 401; never store secrets in the JWT payload or source code.'
      }
    }
  },
  {
    id: 'react_form_validation', test: q => /\breact\b.*\bform\b.*\bvalidat\w*\b|\bform\b.*\bvalidat\w*\b.*\breact\b/i.test(q),
    by: {
      javascript: {
        external: true,
        approach: 'Use controlled inputs, derive validation errors directly from the current values, and validate again on submit. No effect is needed because validation is not an external side effect.',
        code: `import { useState } from 'react';

const validate = values => ({
  name: values.name.trim() ? '' : 'Name is required',
  email: /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(values.email)
    ? ''
    : 'Enter a valid email'
});

export default function CustomerForm({ onSave }) {
  const [values, setValues] = useState({ name: '', email: '' });
  const [submitted, setSubmitted] = useState(false);
  const errors = validate(values);
  const isValid = Object.values(errors).every(error => !error);

  const handleChange = event => {
    const { name, value } = event.target;
    setValues(current => ({ ...current, [name]: value }));
  };

  const handleSubmit = event => {
    event.preventDefault();
    setSubmitted(true);
    if (isValid) onSave(values);
  };

  return (
    <form onSubmit={handleSubmit} noValidate>
      <label>
        Name
        <input name="name" value={values.name} onChange={handleChange} />
      </label>
      {submitted && errors.name && <p role="alert">{errors.name}</p>}

      <label>
        Email
        <input name="email" type="email" value={values.email} onChange={handleChange} />
      </label>
      {submitted && errors.email && <p role="alert">{errors.email}</p>}

      <button type="submit">Save</button>
    </form>
  );
}`,
        say: 'The inputs are controlled, so React state is the source of truth. Validation is a pure calculation from the current values, so I do not use useEffect or duplicate the errors in state. On submit I show the messages and call onSave only when the values are valid. For a larger form I would follow the project library, but keep the same clear validation and accessibility rules.',
        complexity: 'For f fields, validation and submission are O(f) in time and the form state is O(f) in space.',
        edge: 'Trim whitespace, validate invalid email, prevent duplicate submission during an async save, display server-side errors separately, and keep labels and error messages accessible.'
      }
    }
  },
  {
    id: 'angular_rxjs_search', test: q => /\bangular\b.*\brxjs\b|\brxjs\b.*\b(?:angular|search|debounce|switchmap)\b/i.test(q),
    by: {
      typescript: {
        external: true,
        approach: 'Expose the input as an Observable, debounce it, ignore repeated values, and use switchMap so a newer search replaces an older in-flight request.',
        code: `import { ChangeDetectionStrategy, Component, inject, Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { AsyncPipe } from '@angular/common';
import { catchError, debounceTime, distinctUntilChanged, map, Observable, of, startWith, switchMap } from 'rxjs';

interface Customer { id: string; name: string; }

@Injectable({ providedIn: 'root' })
class CustomerApi {
  private readonly http = inject(HttpClient);
  search(term: string): Observable<Customer[]> {
    return this.http.get<Customer[]>('/api/customers', { params: { term } });
  }
}

@Component({
  selector: 'app-customer-search',
  standalone: true,
  imports: [ReactiveFormsModule, AsyncPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: ` + "`" + `<input [formControl]="search" placeholder="Search customers">
    @for (customer of results$ | async; track customer.id) {
      <p>{{ customer.name }}</p>
    }` + "`" + `
})
export class CustomerSearchComponent {
  private readonly api = inject(CustomerApi);
  readonly search = new FormControl('', { nonNullable: true });

  readonly results$ = this.search.valueChanges.pipe(
    startWith(this.search.value),
    map(value => value.trim()),
    debounceTime(300),
    distinctUntilChanged(),
    switchMap(term => term.length < 2
      ? of([])
      : this.api.search(term).pipe(catchError(() => of([]))))
  );
}`,
        say: 'I use an Observable because the input produces many values over time. Debounce avoids calling the API for every key, and distinctUntilChanged ignores the same term. switchMap cancels the previous subscription when a newer value arrives, which avoids stale results. The async pipe manages the UI subscription automatically, so there is no manual subscription to clean up.',
        complexity: 'O(1) stream work per input event, excluding the HTTP request and rendering of n returned customers, which is O(n).',
        edge: 'Short or empty terms, HTTP errors, slow responses, repeated values, and deciding whether errors should be shown instead of returning an empty list.'
      }
    }
  },
  {
    id: 'xunit_tests', test: /\bxunit\b.*\b(?:test|tests|testing)\b|\b(?:write|create|implement|develop)\b.*\bxunit\b/i,
    by: {
      csharp: {
        external: true,
        approach: 'Test observable behaviour with small Arrange-Act-Assert cases: a Theory covers valid inputs and a Fact covers the invalid boundary.',
        code: `using Xunit;

public sealed class DiscountCalculator
{
    public decimal Apply(decimal price, decimal percentage)
    {
        if (price < 0) throw new ArgumentOutOfRangeException(nameof(price));
        if (percentage is < 0 or > 100)
            throw new ArgumentOutOfRangeException(nameof(percentage));

        return price * (1 - percentage / 100m);
    }
}

public sealed class DiscountCalculatorTests
{
    [Theory]
    [InlineData(100, 0, 100)]
    [InlineData(100, 10, 90)]
    [InlineData(80, 25, 60)]
    [InlineData(100, 100, 0)]
    public void Apply_WithValidValues_ReturnsExpectedAmount(
        decimal price,
        decimal percentage,
        decimal expected)
    {
        var sut = new DiscountCalculator();

        decimal actual = sut.Apply(price, percentage);

        Assert.Equal(expected, actual);
    }

    [Fact]
    public void Apply_WithPercentageAboveOneHundred_Throws()
    {
        var sut = new DiscountCalculator();

        Assert.Throws<ArgumentOutOfRangeException>(() => sut.Apply(100, 101));
    }
}`,
        say: 'I test the public behaviour rather than private implementation details. The Theory keeps several valid boundary cases concise, while the Fact makes the invalid rule explicit. Each test follows Arrange, Act and Assert and has one reason to fail. If the class had dependencies, I would mock only external boundaries using the mocking library already adopted by the project.',
        complexity: 'Each test is O(1) in time and space.',
        edge: 'Zero and one-hundred percent, negative price, percentage outside zero to one hundred, decimal precision, and whether rounding belongs in this class or in a separate money policy.'
      }
    }
  },
  {
    id: 'sql_second_highest', test: /\b(?:second|2nd) (?:highest|largest|maximum|max)\b|\bnth highest\b/i,
    by: {
      sql: {
        approach: 'Assume Employees(Id, Salary). Take the highest salary that is lower than the overall maximum, so ties at the top are skipped.',
        code: `SELECT MAX(Salary) AS SecondHighestSalary
FROM Employees
WHERE Salary < (SELECT MAX(Salary) FROM Employees);`,
        say: 'The subquery finds the top salary; the outer query takes the maximum of everything below it. If two people share the top salary, the second highest distinct value is still returned. With no second value, it returns NULL.',
        perf: 'An index on Salary lets both MAX calls read one index edge instead of scanning. For the Nth highest, DENSE_RANK() OVER (ORDER BY Salary DESC) generalizes this.',
        edge: 'Fewer than two distinct salaries (NULL), ties at the top, NULL salaries (ignored by MAX), distinct versus non-distinct meaning of "second highest".'
      }
    }
  },
  {
    id: 'sql_group_having', test: q => /\bgroup by\b|\bhaving\b|\bmore than \w+ (?:orders|rows|records|items|purchases|transactions)\b/i.test(q),
    by: {
      sql: {
        approach: 'Assume Customers(CustomerId, Name) and Orders(OrderId, CustomerId). Group orders per customer and filter the groups with HAVING.',
        code: `SELECT c.CustomerId, c.Name, COUNT(o.OrderId) AS OrderCount
FROM Customers c
JOIN Orders o ON o.CustomerId = c.CustomerId
GROUP BY c.CustomerId, c.Name
HAVING COUNT(o.OrderId) > 5;`,
        say: 'WHERE filters rows before grouping, HAVING filters the groups after aggregation. So I join, group by customer, count the orders, and keep only the customers whose count is greater than five.',
        perf: 'Index Orders(CustomerId) so the join and the grouping can use it; check the execution plan for a scan on Orders. Counting a column from the many side avoids counting NULLs from outer joins.',
        edge: 'Customers with no orders (excluded by the inner join, which is what we want here), "more than five" versus "five or more", duplicated order rows.'
      }
    }
  },
  {
    id: 'sql_join', test: q => /\bjoin\b/i.test(q) && /\b(?:customers?|orders?|employees?|departments?|products?)\b/i.test(q),
    by: {
      sql: {
        approach: 'Assume Customers(CustomerId, Name) and Orders(OrderId, CustomerId, OrderDate, Total). Join on the foreign key; use LEFT JOIN when customers without orders must also appear.',
        code: `SELECT c.Name, o.OrderId, o.OrderDate, o.Total
FROM Customers c
INNER JOIN Orders o ON o.CustomerId = c.CustomerId
ORDER BY o.OrderDate DESC;`,
        say: 'An INNER JOIN returns only customers that have orders, matched through the CustomerId foreign key. If we also need customers with no orders, I switch to LEFT JOIN and the order columns come back as NULL.',
        perf: 'Index the foreign key Orders(CustomerId); select only the needed columns; check the execution plan for hash versus nested loop joins on large tables.',
        edge: 'Customers with no orders, duplicate rows when joining one-to-many, NULL join keys (never match), filters in ON versus WHERE for outer joins.'
      }
    }
  },
  {
    id: 'sql_window_function', test: /\bwindow functions?\b|\brow_number\b|\brunning (?:total|sum)\b|\btop \w+ (?:per|by|in each|for each)\b/i,
    by: {
      sql: {
        approach: 'Assume Employees(EmployeeId, DepartmentId, Salary). Rank rows inside each department with ROW_NUMBER and keep the top ones.',
        code: `WITH Ranked AS (
    SELECT EmployeeId, DepartmentId, Salary,
           ROW_NUMBER() OVER (PARTITION BY DepartmentId ORDER BY Salary DESC) AS rn
    FROM Employees
)
SELECT EmployeeId, DepartmentId, Salary
FROM Ranked
WHERE rn <= 3;`,
        say: 'A window function computes a value per row without collapsing the rows like GROUP BY does. PARTITION BY restarts the numbering for each department, ORDER BY decides the ranking, and the outer WHERE keeps the top three.',
        perf: 'An index on (DepartmentId, Salary DESC) lets SQL Server avoid a sort. Use RANK or DENSE_RANK if ties must share a position; ROW_NUMBER breaks ties arbitrarily.',
        edge: 'Ties (ROW_NUMBER versus RANK), departments with fewer than three employees, NULL salaries (sorted first or last depending on the engine).'
      }
    }
  },
  {
    id: 'sql_pagination', test: /\bpaginat\w*|\bpaging\b|\boffset\b.*\bfetch\b|\bpage (?:number|size)\b/i,
    by: {
      sql: {
        approach: 'Assume Orders(OrderId, OrderDate, Total). Use a deterministic ORDER BY with OFFSET/FETCH (SQL Server syntax).',
        code: `SELECT OrderId, OrderDate, Total
FROM Orders
ORDER BY OrderDate DESC, OrderId DESC
OFFSET @PageSize * (@PageNumber - 1) ROWS
FETCH NEXT @PageSize ROWS ONLY;`,
        say: 'OFFSET skips the rows of the previous pages and FETCH takes one page. The ORDER BY must be deterministic, so I add the key as a tie-breaker; otherwise rows can repeat or disappear between pages.',
        perf: 'OFFSET gets slower on deep pages because it still reads the skipped rows. For large tables use keyset pagination: WHERE (OrderDate, OrderId) is below the last row seen, with an index on those columns.',
        edge: 'Page beyond the last one (empty result), rows inserted between page requests, non-deterministic ordering, page size limits.'
      }
    }
  }
];

/** Resposta pronta { intent, language, text, latencyMs } para pedidos claros de padrões clássicos, ou null. */
export function matchCodingTemplate(question, language) {
  const started = performance.now();
  const q = String(question || '');
  for (const template of TEMPLATES) {
    const hit = typeof template.test === 'function' ? template.test(q) : template.test.test(q);
    const variant = template.by[language];
    if (!hit || !variant) continue;
    return { intent: template.id, language, text: render(language, variant), latencyMs: performance.now() - started };
  }
  return null;
}

export const codingTemplateIds = () => TEMPLATES.map(t => t.id);
export const codingTemplates = TEMPLATES;
